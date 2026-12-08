/**
 * Retenção de dados do cliente (fase 6, LGPD). Rotina diária no worker que APAGA o telefone e a descrição
 * livre de pedidos que já não têm finalidade, mantendo o mínimo exigível.
 *
 * Decisão (documentada em docs/OPERACAO.md e na política de privacidade):
 *  - NUNCA apagamos a linha do pedido; sempre ANONIMIZAMOS. Assim um pedido com vínculo financeiro
 *    (LeadDelivery, FK ON DELETE RESTRICT) nunca precisa ser removido, e um pedido sem vínculo recebe o
 *    mesmo tratamento — uniforme e simples.
 *  - Anonimizar = trocar o telefone por um marcador NÃO telefônico, zerar a descrição livre e marcar
 *    `dadosApagadosEm`. O marcador é um pseudônimo ESTÁVEL do número (anon-<hash>), para que a contagem de
 *    demanda por pessoa distinta (distinct whatsapp) não quebre: o mesmo número vira sempre o mesmo
 *    pseudônimo. A trava de repasse (src/lib/repasse.ts) trata qualquer marcador como telefone apagado e
 *    nunca repassa um lead anonimizado. O registro financeiro mínimo (LeadDelivery/BillingPayment) fica.
 *
 * Prazos (a partir de createdAt, único carimbo de tempo do Lead; env com padrão seguro):
 *  - EXPIRED, REVOKED, NOT_REQUESTED ou sem autorização de repasse (consentAt nulo): após RETENCAO_LGPD_DIAS (30).
 *  - Entregue (deliveryState DELIVERED): mantém o telefone RETENCAO_LGPD_ENTREGUE_DIAS (90) após a entrega
 *    (a partir de entregueEm) e depois também é anonimizado — o profissional já recebeu o contato.
 *
 * Telefones de PROFISSIONAIS não entram nesta rotina.
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { PREFIXO_TELEFONE_APAGADO, telefoneApagado } from "./repasse";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export const RETENCAO_KEY = "retencao:lastRunAt";

function inteiro(valor: string | undefined, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= 1 && n <= 36500 ? n : padrao;
}
export function retencaoDias(env: Env = process.env): number {
  return inteiro(env.RETENCAO_LGPD_DIAS, 30);
}
export function retencaoEntregueDias(env: Env = process.env): number {
  return inteiro(env.RETENCAO_LGPD_ENTREGUE_DIAS, 90);
}

/** Pseudônimo não telefônico e estável do número (preserva a contagem por pessoa distinta). Não reversível. */
function pseudonimo(whatsapp: string): string {
  return PREFIXO_TELEFONE_APAGADO + createHash("sha256").update(whatsapp).digest("hex").slice(0, 16);
}

/** Anonimiza um lead (idempotente: pula telefone já apagado). */
async function anonimizar(db: Db, lead: { id: string; whatsapp: string }): Promise<boolean> {
  if (telefoneApagado(lead.whatsapp)) return false;
  await db.lead.update({ where: { id: lead.id }, data: {
    whatsapp: pseudonimo(lead.whatsapp), descricao: null, dadosApagadosEm: new Date(),
  } });
  return true;
}

/**
 * Executa a anonimização dos pedidos vencidos (não checa a cadência — ver rodarRetencaoLgpdSeDevido).
 * Processa em lote (até `max`); o restante é pego na próxima execução. Devolve quantos foram anonimizados.
 */
export async function rodarRetencaoLgpd(db: Db, agora: Date = new Date(), max = 1000): Promise<number> {
  const corte30 = new Date(agora.getTime() - retencaoDias() * 86400000);
  const corte90 = new Date(agora.getTime() - retencaoEntregueDias() * 86400000);
  // Pedidos sem finalidade há mais de 30 dias (nunca autorizados, expirados ou revogados).
  const semEntrega = await db.lead.findMany({
    where: {
      dadosApagadosEm: null,
      OR: [
        { deliveryState: { in: ["EXPIRED", "REVOKED", "NOT_REQUESTED"] }, createdAt: { lt: corte30 } },
        { consentAt: null, createdAt: { lt: corte30 } },
      ],
    },
    take: max, select: { id: true, whatsapp: true },
  });
  // Entregues: telefone mantido 90 dias após a entrega, depois anonimizado.
  const entregues = await db.lead.findMany({
    where: {
      dadosApagadosEm: null, deliveryState: "DELIVERED",
      entregas: { some: { estado: "ENTREGUE", entregueEm: { lt: corte90 } } },
    },
    take: max, select: { id: true, whatsapp: true },
  });
  let anonimizados = 0;
  const vistos = new Set<string>();
  for (const lead of [...semEntrega, ...entregues]) {
    if (vistos.has(lead.id)) continue;
    vistos.add(lead.id);
    if (await anonimizar(db, lead)) anonimizados++;
  }
  return anonimizados;
}

/**
 * Roda a retenção no máximo UMA vez por dia. Marca `retencao:lastRunAt` no SystemState de forma atômica
 * (só reclama a execução se a última foi há mais de 24 h), para dois workers concorrentes não rodarem juntos.
 */
export async function rodarRetencaoLgpdSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<{ rodou: boolean; anonimizados: number }> {
  const corte = new Date(agora.getTime() - 86400000).toISOString();
  const agoraIso = agora.toISOString();
  const reclamou = await db.$transaction(async (tx) => {
    const existente = await tx.systemState.findUnique({ where: { key: RETENCAO_KEY } });
    if (!existente) { await tx.systemState.create({ data: { key: RETENCAO_KEY, value: agoraIso } }); return true; }
    // Comparação lexicográfica de ISO 8601 UTC = ordem cronológica.
    if (existente.value < corte) { await tx.systemState.update({ where: { key: RETENCAO_KEY }, data: { value: agoraIso } }); return true; }
    return false;
  });
  if (!reclamou) return { rodou: false, anonimizados: 0 };
  const anonimizados = await rodarRetencaoLgpd(db, agora);
  return { rodou: true, anonimizados };
}
