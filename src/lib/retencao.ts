/**
 * Retenção de dados do cliente (fase 6, LGPD). Rotina diária no worker que ANONIMIZA o telefone e a
 * descrição livre de pedidos sem finalidade, mantendo o mínimo exigível.
 *
 * Decisão (documentada em docs/OPERACAO.md e na política de privacidade):
 *  - NUNCA apagamos a linha do pedido; sempre ANONIMIZAMOS. Assim um pedido com vínculo financeiro
 *    (LeadDelivery, FK ON DELETE RESTRICT) nunca precisa ser removido, e um pedido sem vínculo recebe o
 *    mesmo tratamento — uniforme e simples.
 *  - Anonimizar = trocar o telefone por um pseudônimo NÃO telefônico, zerar a descrição livre e marcar
 *    `dadosApagadosEm`. O pseudônimo é um HMAC do número com uma chave secreta (env
 *    `RETENCAO_PSEUDONIMO_SEGREDO`, ou um sal aleatório guardado no SystemState) — determinístico (o mesmo
 *    número vira sempre o mesmo pseudônimo, preservando a contagem por pessoa distinta) e resistente a
 *    força bruta sem a chave. A trava de repasse (src/lib/repasse.ts) trata qualquer pseudônimo como
 *    telefone apagado e nunca repassa um lead anonimizado.
 *  - Também apagamos as CÓPIAS do telefone nas mensagens (outbox) ligadas ao pedido. O worker ainda faz
 *    uma limpeza geral das mensagens terminais antigas (ver /api/internal/jobs). O registro financeiro
 *    mínimo (LeadDelivery/BillingPayment/NotaFiscal) fica, sem telefone.
 *
 * Prazos medidos a partir de `updatedAt` (a última transição do pedido — expiração/revogação/entrega),
 * não de `createdAt`; env com padrão seguro:
 *  - EXPIRED, REVOKED, NOT_REQUESTED, DUPLICATE, REVIEW ou sem autorização (consentAt nulo): após
 *    RETENCAO_LGPD_DIAS (30) da transição.
 *  - Entregue (deliveryState DELIVERED): mantém o telefone RETENCAO_LGPD_ENTREGUE_DIAS (90) após a entrega
 *    (entregueEm da LeadDelivery; sem ela — entregas legadas — a partir de updatedAt) e depois anonimiza.
 *
 * Telefones de PROFISSIONAIS não entram nesta rotina.
 */
import { createHmac, randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { PREFIXO_TELEFONE_APAGADO, telefoneApagado } from "./repasse";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export const RETENCAO_KEY = "retencao:lastRunAt";
export const RETENCAO_SALT_KEY = "retencao:salt";
// Sentinela "antiga" para a primeira criação da marca (qualquer corte é maior que ela).
const SENTINELA = "1970-01-01T00:00:00.000Z";

/** Estados terminais sem repasse em que o telefone não tem mais finalidade (medidos a partir de updatedAt). */
const ESTADOS_SEM_FINALIDADE = ["EXPIRED", "REVOKED", "NOT_REQUESTED", "DUPLICATE", "REVIEW"];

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

/** Chave do pseudônimo: o segredo do env, ou um sal aleatório estável guardado no SystemState. */
async function segredoPseudonimo(db: Db): Promise<string> {
  const env = (process.env.RETENCAO_PSEUDONIMO_SEGREDO ?? "").trim();
  if (env) return env;
  await db.systemState.createMany({ data: [{ key: RETENCAO_SALT_KEY, value: randomBytes(32).toString("hex") }], skipDuplicates: true });
  const row = await db.systemState.findUnique({ where: { key: RETENCAO_SALT_KEY } });
  return row?.value ?? "pedreirosbr-retencao";
}

/** Pseudônimo não telefônico, estável e com chave (preserva contagem por pessoa; resiste a força bruta). */
function pseudonimo(segredo: string, whatsapp: string): string {
  return PREFIXO_TELEFONE_APAGADO + createHmac("sha256", segredo).update(whatsapp).digest("hex").slice(0, 16);
}

/** Candidatos de destinatário das mensagens voltadas ao cliente (nacional e internacional). */
function recipientsDoCliente(whatsapp: string): string[] {
  return whatsapp.startsWith("55") ? [whatsapp] : [whatsapp, `55${whatsapp}`];
}

/**
 * Anonimiza um lead e apaga as cópias do telefone nas mensagens (idempotente: pula telefone já apagado).
 * Recebe uma TRANSAÇÃO: a marcação de anonimizado (dadosApagadosEm) e TODA a limpeza (telefone, mensagens,
 * fotos e textos do escopo) são atômicas — se algo falhar, nada fica marcado como apagado sem a limpeza,
 * e a próxima execução refaz o lead inteiro.
 */
async function anonimizar(db: Prisma.TransactionClient, segredo: string, lead: { id: string; whatsapp: string }): Promise<boolean> {
  if (telefoneApagado(lead.whatsapp)) return false;
  await db.lead.update({ where: { id: lead.id }, data: {
    whatsapp: pseudonimo(segredo, lead.whatsapp), descricao: null, dadosApagadosEm: new Date(),
  } });
  // Cópias do telefone do cliente nas mensagens deste pedido: a entrega ao profissional (payload.phone/leadId)
  // e as confirmações/avisos enviados ao próprio cliente (recipient = telefone do cliente).
  await db.outboundMessage.deleteMany({ where: { kind: "LEAD", payload: { path: ["leadId"], equals: lead.id } } });
  await db.outboundMessage.deleteMany({ where: { recipient: { in: recipientsDoCliente(lead.whatsapp) } } });
  // Escopo do cliente (fase 11): apaga as fotos do pedido e limpa os textos livres curtos do escopo
  // (medidas/bairro/serviço/prazo). O escopo em si é marcado anonimizado (mantém só o estado terminal).
  await db.leadFoto.deleteMany({ where: { leadId: lead.id } });
  await db.leadScope.updateMany({ where: { leadId: lead.id }, data: {
    estado: "EXPIRADO", servicoTexto: null, medidas: null, bairro: null, prazo: null,
  } });
  return true;
}

/**
 * Executa a anonimização dos pedidos vencidos (não checa a cadência — ver rodarRetencaoLgpdSeDevido).
 * Processa em lote (até `max`); o restante é pego na próxima execução. Devolve quantos foram anonimizados.
 */
export async function rodarRetencaoLgpd(db: PrismaClient, agora: Date = new Date(), max = 1000): Promise<number> {
  const corte30 = new Date(agora.getTime() - retencaoDias() * 86400000);
  const corte90 = new Date(agora.getTime() - retencaoEntregueDias() * 86400000);
  const segredo = await segredoPseudonimo(db);
  // Sem finalidade há mais de 30 dias da transição (expirados/revogados/não solicitados/duplicados/revisão
  // ou sem autorização de repasse). Mede por updatedAt (a última transição), não por createdAt.
  const semFinalidade = await db.lead.findMany({
    where: {
      dadosApagadosEm: null,
      OR: [
        { deliveryState: { in: ESTADOS_SEM_FINALIDADE }, updatedAt: { lt: corte30 } },
        { consentAt: null, deliveryState: { notIn: ["WAITING_PROFESSIONAL", "QUEUED"] }, updatedAt: { lt: corte30 } },
      ],
    },
    take: max, select: { id: true, whatsapp: true },
  });
  // Entregues: telefone mantido 90 dias após a entrega. Com LeadDelivery ENTREGUE usa entregueEm; sem ela
  // (entregas legadas), usa updatedAt como melhor aproximação da data de entrega.
  const entregues = await db.lead.findMany({
    where: {
      dadosApagadosEm: null, deliveryState: "DELIVERED",
      OR: [
        { entregas: { some: { estado: "ENTREGUE", entregueEm: { lt: corte90 } } } },
        { entregas: { none: { estado: "ENTREGUE" } }, updatedAt: { lt: corte90 } },
      ],
    },
    take: max, select: { id: true, whatsapp: true },
  });
  let anonimizados = 0;
  const vistos = new Set<string>();
  for (const lead of [...semFinalidade, ...entregues]) {
    if (vistos.has(lead.id)) continue;
    vistos.add(lead.id);
    // Cada pedido é anonimizado em sua PRÓPRIA transação (atômica: marca + limpeza juntas).
    if (await db.$transaction((tx) => anonimizar(tx, segredo, lead))) anonimizados++;
  }
  return anonimizados;
}

/**
 * Roda a retenção no máximo UMA vez por dia, com reserva ATÔMICA (um único UPDATE condicional serializa
 * dois workers concorrentes). Em caso de falha parcial, devolve a marca para o passado, para o próximo tick
 * retomar no mesmo dia em vez de adiar 24 h.
 */
export async function rodarRetencaoLgpdSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<{ rodou: boolean; anonimizados: number }> {
  const corte = new Date(agora.getTime() - 86400000).toISOString();
  const agoraIso = agora.toISOString();
  // Garante a existência da marca (primeira vez) sem corrida.
  await db.systemState.createMany({ data: [{ key: RETENCAO_KEY, value: SENTINELA }], skipDuplicates: true });
  // Reserva atômica: só reclama se a última execução foi há mais de 24 h (comparação lexicográfica de ISO UTC).
  const reserva = await db.systemState.updateMany({ where: { key: RETENCAO_KEY, value: { lt: corte } }, data: { value: agoraIso } });
  if (!reserva.count) return { rodou: false, anonimizados: 0 };
  try {
    const anonimizados = await rodarRetencaoLgpd(db, agora);
    return { rodou: true, anonimizados };
  } catch (e) {
    // Falha parcial: devolve a marca ao passado para o próximo tick retomar hoje (não adia por um dia).
    await db.systemState.updateMany({ where: { key: RETENCAO_KEY, value: agoraIso }, data: { value: SENTINELA } }).catch(() => {});
    throw e;
  }
}
