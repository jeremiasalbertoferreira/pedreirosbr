/**
 * Disjuntor da cobrança (fase 6). Decisão do dono (08/12/2026): a cobrança CONTINUA LIGADA por padrão.
 * Este módulo só existe para PAUSAR a cobrança rapidamente, sem redeploy, se for preciso — e de forma
 * que exista UMA decisão, dobrada dentro de `cobrancaAutomaticaHabilitada` (asaas.ts), do replicante
 * `cobrancaLigada` (pedidos.ts) e de `modeloPorClienteAtivo` (proposta.ts).
 *
 * Padrão (nada setado) = cobrança normal. Duas formas de pausar:
 *   1. env `COBRANCA_DISJUNTOR_PAUSADA=true` — pausa dura, imediata e durável (sobrevive a restart),
 *      ideal para uma parada garantida por deploy.
 *   2. SystemState `cobranca:disjuntor` — liga/desliga ao vivo pelo POST autenticado em
 *      /api/internal/operations (registra quem/quando). Lido do banco e mantido num cache em processo,
 *      atualizado a cada tick do worker e imediatamente no toggle.
 *
 * Pausado: nenhuma cobrança NOVA é emitida (avulsa ou assinatura nova) e o profissional além do limite
 * grátis não recebe oferta paga (mesmo comportamento de "billing desligado"). Cobranças já emitidas
 * continuam conciliando pelo webhook e, se pagas no prazo, entregam — porque a entrega do telefone no
 * webhook NÃO passa por este gate. Cancelamentos e conciliação também seguem funcionando.
 *
 * Nota de consistência entre processos: o cache é de processo único (o deploy é single-container; o worker
 * e as páginas rodam no mesmo processo). O env é o override duro que não depende do cache. Páginas que só
 * leem texto podem ficar com o estado defasado por poucos segundos após um restart frio até o primeiro
 * tick do worker/webhook aquecer o cache; o caminho de dinheiro (emissão) é sempre atravessado pelo
 * webhook do WhatsApp ou pelo worker, que recarregam o estado antes de decidir.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export const DISJUNTOR_KEY = "cobranca:disjuntor";

// Último estado conhecido do SystemState. Começa "não pausado" (padrão = cobrança normal).
let cachePausado = false;

/** Env de pausa dura: prioridade máxima, independe do banco e do cache. */
function envPausa(env: Env = process.env): boolean {
  return (env.COBRANCA_DISJUNTOR_PAUSADA ?? "").trim().toLowerCase() === "true";
}

/** Interpreta o valor guardado no SystemState (`{"pausado":true,...}`). Qualquer coisa inválida = não pausado. */
function lerPausado(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const obj = JSON.parse(value);
    return obj && typeof obj === "object" && obj.pausado === true;
  } catch {
    return false;
  }
}

/** Decisão síncrona única: a cobrança está pausada? (env de pausa dura OU estado do disjuntor em cache). */
export function disjuntorPausado(env: Env = process.env): boolean {
  return envPausa(env) || cachePausado;
}

/** Recarrega o estado do disjuntor do SystemState para o cache. Fail-safe: erro mantém o último valor. */
export async function carregarDisjuntor(db: Db): Promise<boolean> {
  try {
    const row = await db.systemState.findUnique({ where: { key: DISJUNTOR_KEY } });
    cachePausado = lerPausado(row?.value);
  } catch {
    // Mantém o último estado conhecido: um erro de banco não deve religar a cobrança sozinho.
  }
  return disjuntorPausado();
}

/**
 * Liga/desliga o disjuntor (operador). Grava quem/quando no SystemState e atualiza o cache em processo.
 * Não mexe no env `COBRANCA_DISJUNTOR_PAUSADA` (pausa dura), que continua tendo prioridade.
 */
export async function definirDisjuntor(db: Db, pausado: boolean, por: string): Promise<{ pausado: boolean; por: string; em: string }> {
  const estado = { pausado, por: por.slice(0, 80), em: new Date().toISOString() };
  const value = JSON.stringify(estado);
  await db.systemState.upsert({ where: { key: DISJUNTOR_KEY }, create: { key: DISJUNTOR_KEY, value }, update: { value } });
  cachePausado = pausado;
  return estado;
}

/** Estado atual do disjuntor para diagnóstico (lê o SystemState; não inclui o env de pausa dura). */
export async function estadoDisjuntor(db: Db): Promise<{ pausado: boolean; por?: string; em?: string } | null> {
  const row = await db.systemState.findUnique({ where: { key: DISJUNTOR_KEY } });
  if (!row) return null;
  try {
    const obj = JSON.parse(row.value);
    return { pausado: obj.pausado === true, por: typeof obj.por === "string" ? obj.por : undefined, em: typeof obj.em === "string" ? obj.em : undefined };
  } catch {
    return null;
  }
}
