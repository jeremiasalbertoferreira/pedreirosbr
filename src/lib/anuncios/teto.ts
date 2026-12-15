/**
 * Teto de gasto diário da chave de API (fase 21) — o "propor e confirmar". Um agente só pode comprometer,
 * sozinho, até o teto diário definido pelo humano na chave. O COMPROMISSO DIÁRIO ESTIMADO é a soma, sobre as
 * campanhas ATIVAS do anunciante, do máximo que cada uma pode gastar por dia:
 *   - CPC: o orçamento diário (o teto de gasto que a campanha já tem);
 *   - patrocínio (local/categoria): o preço do mês rateado por 30 dias.
 *
 * Quando uma operação do agente (ativar campanha, subir orçamento, comprar patrocínio) faria o compromisso
 * diário estimado PASSAR do teto da chave, a operação NÃO é aplicada: vira uma AnuncioProposta para um humano
 * confirmar no painel. Recarga não entra aqui (quem paga é humano). Teto 0 → fail-closed (todo gasto confirma).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { PATROCINIO_PERIODO_DIAS } from "./config";

type CampanhaMin = {
  tipo: string;
  status: string;
  orcamentoDiarioCentavos: number | null;
  precoMensalCentavos: number | null;
};

/** Máximo que a campanha pode gastar por dia (centavos), supondo-a ATIVA. */
export function compromissoDiarioDaCampanha(c: CampanhaMin, orcamentoOverride?: number | null): number {
  if (c.tipo === "CPC") {
    const orc = orcamentoOverride != null ? orcamentoOverride : c.orcamentoDiarioCentavos ?? 0;
    return Math.max(0, orc);
  }
  const mensal = c.precoMensalCentavos ?? 0;
  return Math.ceil(Math.max(0, mensal) / PATROCINIO_PERIODO_DIAS);
}

/** Soma do compromisso diário das campanhas ATIVAS do anunciante, podendo excluir uma campanha. */
export async function compromissoDiarioAtualCentavos(
  anuncianteId: string,
  excluirCampanhaId?: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<number> {
  const ativas = await db.anuncioCampanha.findMany({
    where: { anuncianteId, status: "ATIVA", ...(excluirCampanhaId ? { id: { not: excluirCampanhaId } } : {}) },
    select: { tipo: true, status: true, orcamentoDiarioCentavos: true, precoMensalCentavos: true },
  });
  return ativas.reduce((s, c) => s + compromissoDiarioDaCampanha(c), 0);
}

/**
 * Dada a operação de gasto, calcula o compromisso diário PROJETADO (já com a campanha alvo no estado novo) e
 * decide se passa do teto. Devolve { projetadoCentavos, passaDoTeto }.
 */
export async function avaliarTeto(opts: {
  anuncianteId: string;
  tetoCentavos: number;
  campanhaId: string;
  campanhaProjetada: CampanhaMin;
  orcamentoOverride?: number | null;
}): Promise<{ projetadoCentavos: number; passaDoTeto: boolean }> {
  const semAlvo = await compromissoDiarioAtualCentavos(opts.anuncianteId, opts.campanhaId);
  const doAlvo = compromissoDiarioDaCampanha({ ...opts.campanhaProjetada, status: "ATIVA" }, opts.orcamentoOverride);
  const projetadoCentavos = semAlvo + doAlvo;
  return { projetadoCentavos, passaDoTeto: projetadoCentavos > opts.tetoCentavos };
}
