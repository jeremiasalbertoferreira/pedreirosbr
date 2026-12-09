/**
 * Worker da máquina de estados das células (fase 13). Roda 1x/dia (guardado por SystemState), recalcula o
 * estado de cada célula cidade × ofício a partir de Evento/dados reais e grava o histórico em CelulaEvento.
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
      const criada = await db.celula.create({ data: { territorySlug: slug, oficio, estado: alvo.estado, desde: agora, motivo: alvo.motivo } });
      await db.celulaEvento.create({ data: { celulaId: criada.id, de: null, para: alvo.estado, motivo: alvo.motivo } });
      transicoes++;
      continue;
    }
    if (existente.estado !== alvo.estado) {
      await db.celula.update({ where: { id: existente.id }, data: { estado: alvo.estado, desde: agora, motivo: alvo.motivo } });
      await db.celulaEvento.create({ data: { celulaId: existente.id, de: existente.estado, para: alvo.estado, motivo: alvo.motivo } });
      transicoes++;
    } else {
      // Mesmo estado: só atualiza o motivo (mantém `desde` e não grava histórico).
      await db.celula.update({ where: { id: existente.id }, data: { motivo: alvo.motivo } });
    }
  }
  return { avaliadas, transicoes };
}

/** Executa no máximo 1x/dia, guardado por SystemState (mesmo padrão da retenção LGPD). */
export async function atualizarCelulasSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<ResultadoCelulas | null> {
  try {
    const row = await db.systemState.findUnique({ where: { key: CELULAS_LAST_RUN_KEY } });
    if (row) {
      const ultima = new Date(row.value).getTime();
      if (Number.isFinite(ultima) && agora.getTime() - ultima < 20 * 3600000) return null; // < 20h: já rodou hoje
    }
    const r = await atualizarCelulas(db, getOficioAtivo().slug, agora);
    const valor = agora.toISOString();
    await db.systemState.upsert({ where: { key: CELULAS_LAST_RUN_KEY }, create: { key: CELULAS_LAST_RUN_KEY, value: valor }, update: { value: valor } });
    return r;
  } catch {
    // Nunca quebra o worker por causa das células.
    return null;
  }
}
