/**
 * Worker da máquina de estados das células (fase 13). Roda 1x/dia (guardado atomicamente por SystemState),
 * recalcula o estado de cada célula cidade × ofício a partir de Evento/dados reais e grava o histórico em
 * CelulaEvento.
 *
 * Consistência: estado (Celula) e histórico (CelulaEvento) são gravados na MESMA transação — nunca ficam
 * divergentes. Concorrência: a marca diária é adquirida de forma atômica (um único UPDATE condicional);
 * duas execuções concorrentes não recalculam juntas. Em falha, a marca é restaurada para permitir retry.
 *
 * Só processa slugs que são CIDADES conhecidas (a célula é de nível cidade; eventos de bairro não criam
 * célula de bairro). O ofício é o ofício ativo desta instância (getOficioAtivo). Linhas FECHADA só nascem
 * quando a célula sai de FECHADA — uma cidade quieta não vira 851 linhas de ruído no banco.
 */
import type { PrismaClient } from "@prisma/client";
import { getOficioAtivo } from "../../oficios";
import { getCidade } from "../data/cidades";
import { lerLimiaresCelula } from "./config";
import { proximoEstado, type EstadoCelula, type SinaisCelula } from "./estados";
import { coletarSinaisCelulas } from "./sinais";

export const CELULAS_LAST_RUN_KEY = "celulas:lastRunAt";
/** Mínimo entre execuções (horas): evita recalcular mais de ~1x/dia. */
export const CELULAS_INTERVALO_HORAS = 20;

const SINAIS_ZERO: SinaisCelula = {
  consentidosDemanda: 0, calculosDemanda: 0, perfisPublicados: 0, ativos: 0,
  atendimento: null, consentidosLiquida: 0, consentidosSemPedido: 0, temAtividade: false,
};

export interface ResultadoCelulas {
  avaliadas: number;
  transicoes: number;
}

/**
 * Recalcula todas as células do ofício e grava transições/histórico. Retorna quantas foram avaliadas e
 * quantas mudaram de estado. Idempotente no dia: rodar de novo sem novos dados não gera transição.
 */
export async function atualizarCelulas(db: PrismaClient, oficio: string = getOficioAtivo().slug, agora: Date = new Date()): Promise<ResultadoCelulas> {
  const cfg = lerLimiaresCelula();
  const sinaisPorCidade = await coletarSinaisCelulas(db, oficio, cfg, agora);
  const existentes = await db.celula.findMany({ where: { oficio }, select: { id: true, territorySlug: true, estado: true } });
  const existentePorSlug = new Map(existentes.map((c) => [c.territorySlug, c]));

  // União: cidades com sinal + células já existentes (para deixarem cair em DORMENTE quando o sinal some).
  const slugs = new Set<string>([...sinaisPorCidade.keys(), ...existentePorSlug.keys()]);
  let avaliadas = 0;
  let transicoes = 0;
  for (const slug of slugs) {
    if (!getCidade(slug)) continue; // a célula é de nível cidade
    avaliadas++;
    const existente = existentePorSlug.get(slug);
    const atual: EstadoCelula = (existente?.estado as EstadoCelula) ?? "FECHADA";
    const sinais = sinaisPorCidade.get(slug) ?? SINAIS_ZERO;
    const alvo = proximoEstado(atual, sinais, cfg);

    if (!existente) {
      if (alvo.estado === "FECHADA") continue; // cidade quieta sem histórico não precisa de linha
      // Estado + histórico na MESMA transação: nunca divergem.
      await db.$transaction(async (tx) => {
        const criada = await tx.celula.create({ data: { territorySlug: slug, oficio, estado: alvo.estado, desde: agora, motivo: alvo.motivo } });
        await tx.celulaEvento.create({ data: { celulaId: criada.id, de: null, para: alvo.estado, motivo: alvo.motivo } });
      });
      transicoes++;
      continue;
    }
    if (existente.estado !== alvo.estado) {
      await db.$transaction(async (tx) => {
        await tx.celula.update({ where: { id: existente.id }, data: { estado: alvo.estado, desde: agora, motivo: alvo.motivo } });
        await tx.celulaEvento.create({ data: { celulaId: existente.id, de: existente.estado, para: alvo.estado, motivo: alvo.motivo } });
      });
      transicoes++;
    } else {
      // Mesmo estado: só atualiza o motivo (mantém `desde` e não grava histórico).
      await db.celula.update({ where: { id: existente.id }, data: { motivo: alvo.motivo } });
    }
  }
  return { avaliadas, transicoes };
}

/**
 * Executa no máximo 1x/dia. A marca é adquirida de forma ATÔMICA (UPDATE condicional sobre a última
 * execução): só quem conseguir avançar a marca recalcula. Em falha, a marca volta ao valor anterior para
 * permitir retry na próxima passada do worker. Nunca quebra o worker.
 */
export async function atualizarCelulasSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<ResultadoCelulas | null> {
  try {
    const corteIso = new Date(agora.getTime() - CELULAS_INTERVALO_HORAS * 3600000).toISOString();
    const agoraIso = agora.toISOString();
    // Garante a linha sem corrida (INSERT ... ON CONFLICT DO NOTHING).
    await db.systemState.createMany({ data: [{ key: CELULAS_LAST_RUN_KEY, value: "1970-01-01T00:00:00.000Z" }], skipDuplicates: true });
    const anterior = await db.systemState.findUnique({ where: { key: CELULAS_LAST_RUN_KEY } });
    // Aquisição atômica: só avança se a última execução for anterior ao corte (ISO compara cronologicamente).
    const claim = await db.systemState.updateMany({ where: { key: CELULAS_LAST_RUN_KEY, value: { lt: corteIso } }, data: { value: agoraIso } });
    if (claim.count === 0) return null; // já rodou hoje ou outra execução adquiriu a marca
    try {
      return await atualizarCelulas(db, getOficioAtivo().slug, agora);
    } catch {
      // Restaura a marca anterior para permitir retry (só se ainda estiver com a NOSSA marca).
      if (anterior) await db.systemState.updateMany({ where: { key: CELULAS_LAST_RUN_KEY, value: agoraIso }, data: { value: anterior.value } }).catch(() => {});
      return null;
    }
  } catch {
    return null;
  }
}
