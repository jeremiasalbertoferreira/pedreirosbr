/**
 * Livro-razão do saldo pré-pago do anunciante (fase 20). REGRAS DE OURO:
 *  - o saldo é a SOMA de AnuncioLancamento.valorCentavos (positivo crédito, negativo débito);
 *    Anunciante.saldoCentavos é só um CACHE, conferido em teste contra a soma do livro-razão;
 *  - o saldo NUNCA fica negativo: todo débito é feito sob trava da linha do anunciante (SELECT … FOR UPDATE),
 *    recalculando o saldo dentro da transação, e é recusado se não houver saldo;
 *  - idempotência por (tipo, referencia): índice único no banco. Repetir o mesmo lançamento (ex.: reentrega
 *    do webhook de recarga, ou retry do mesmo clique) NÃO credita/debita duas vezes.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../db";

export type TipoLancamento = "CREDITO_RECARGA" | "DEBITO_CLIQUE" | "DEBITO_MENSAL" | "ESTORNO" | "AJUSTE";

export interface ResultadoLancamento {
  ok: boolean;
  motivo?: string;
  saldoApos?: number;
  idempotente?: boolean;
}

/** Soma do livro-razão (a VERDADE do saldo). Para conferência e leitura. */
export async function saldoReal(anuncianteId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<number> {
  const r = await db.anuncioLancamento.aggregate({ _sum: { valorCentavos: true }, where: { anuncianteId } });
  return r._sum.valorCentavos ?? 0;
}

/**
 * Aplica um lançamento sob trava da linha do anunciante. Débito (valorCentavos < 0) é recusado se o saldo
 * ficaria negativo. Idempotente por (tipo, referencia). Atualiza o cache Anunciante.saldoCentavos.
 */
export async function aplicarLancamento(opts: {
  anuncianteId: string; tipo: TipoLancamento; valorCentavos: number; referencia?: string | null; motivo?: string;
}): Promise<ResultadoLancamento> {
  if (!Number.isInteger(opts.valorCentavos) || opts.valorCentavos === 0) return { ok: false, motivo: "valor_invalido" };
  const referencia = opts.referencia ?? null;
  return prisma.$transaction(async (tx) => {
    // Trava da linha do anunciante: serializa créditos/débitos concorrentes do mesmo anunciante.
    await tx.$queryRaw`SELECT "id" FROM "Anunciante" WHERE "id" = ${opts.anuncianteId} FOR UPDATE`;
    // Idempotência: se já existe o lançamento com esta (tipo, referencia), não reaplica.
    if (referencia !== null) {
      const existente = await tx.anuncioLancamento.findUnique({ where: { tipo_referencia: { tipo: opts.tipo, referencia } } });
      if (existente) return { ok: true, idempotente: true, saldoApos: existente.saldoApos };
    }
    const saldo = (await tx.anuncioLancamento.aggregate({ _sum: { valorCentavos: true }, where: { anuncianteId: opts.anuncianteId } }))._sum.valorCentavos ?? 0;
    const saldoApos = saldo + opts.valorCentavos;
    if (saldoApos < 0) return { ok: false, motivo: "saldo_insuficiente", saldoApos: saldo };
    try {
      await tx.anuncioLancamento.create({ data: {
        anuncianteId: opts.anuncianteId, tipo: opts.tipo, valorCentavos: opts.valorCentavos,
        referencia, saldoApos, motivo: opts.motivo ?? null,
      } });
    } catch (error) {
      // Corrida: outro processo inseriu o mesmo (tipo, referencia). Idempotente.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && referencia !== null) {
        const existente = await tx.anuncioLancamento.findUnique({ where: { tipo_referencia: { tipo: opts.tipo, referencia } } });
        if (existente) return { ok: true, idempotente: true, saldoApos: existente.saldoApos };
      }
      throw error;
    }
    await tx.anunciante.update({ where: { id: opts.anuncianteId }, data: { saldoCentavos: saldoApos } });
    return { ok: true, saldoApos };
  });
}

/** Crédito de recarga paga (idempotente por paymentId). */
export function creditarRecarga(anuncianteId: string, valorCentavos: number, paymentId: string): Promise<ResultadoLancamento> {
  return aplicarLancamento({ anuncianteId, tipo: "CREDITO_RECARGA", valorCentavos: Math.abs(valorCentavos), referencia: paymentId });
}

/** Débito de clique (idempotente por id do clique). */
export function debitarClique(anuncianteId: string, valorCentavos: number, cliqueRef: string): Promise<ResultadoLancamento> {
  return aplicarLancamento({ anuncianteId, tipo: "DEBITO_CLIQUE", valorCentavos: -Math.abs(valorCentavos), referencia: cliqueRef });
}

/** Débito mensal de patrocínio (idempotente por campanhaId+período). */
export function debitarMensal(anuncianteId: string, valorCentavos: number, referencia: string): Promise<ResultadoLancamento> {
  return aplicarLancamento({ anuncianteId, tipo: "DEBITO_MENSAL", valorCentavos: -Math.abs(valorCentavos), referencia });
}

/** Ajuste/estorno manual do operador (crédito positivo ou débito negativo). */
export function ajusteManual(anuncianteId: string, deltaCentavos: number, motivo: string, estorno = false): Promise<ResultadoLancamento> {
  return aplicarLancamento({ anuncianteId, tipo: estorno ? "ESTORNO" : "AJUSTE", valorCentavos: deltaCentavos, referencia: null, motivo });
}
