/**
 * Dados e ações dos anúncios para o painel do operador (fase 20). Sem PII do cliente; o anunciante é
 * identificado pelo código público. Ações: moderar criativos, suspender anunciante (pausa todas as
 * campanhas), ver recargas em REVISAO, saldo total em custódia, receita do mês (débitos) e top campanhas.
 */
import { prisma } from "../db";
import { adsHabilitado, adsCobrancaHabilitada, segredoAnuncios, diaSaoPaulo } from "./config";
import { labelCategoria } from "./categorias";
import { ajusteManual } from "./saldo";

export interface EstadoAnuncios {
  habilitado: boolean;
  cobrancaHabilitada: boolean;
  temSegredo: boolean;
  motivo: string;
}

export function estadoAnuncios(): EstadoAnuncios {
  const habilitado = adsHabilitado();
  const cobrancaHabilitada = adsCobrancaHabilitada();
  const temSegredo = segredoAnuncios() !== null;
  let motivo = "ligado";
  if (!habilitado) motivo = "ADS_HABILITADO não está ligado (nenhuma peça é servida)";
  else if (!temSegredo) motivo = "sem ADS_SEGREDO/RETENCAO_PSEUDONIMO_SEGREDO (nenhuma peça é servida)";
  return { habilitado, cobrancaHabilitada, temSegredo, motivo };
}

export interface PainelAnuncios {
  estado: EstadoAnuncios;
  porStatus: { status: string; total: number }[];
  filaCriativos: { criativoId: string; codigo: string; anunciante: string; titulo: string; texto: string; temLogo: boolean; motivo: string | null }[];
  recargasRevisao: { anunciante: string; valorCentavos: number; criadaEm: string }[];
  saldoCustodiaCentavos: number;
  receitaMesCentavos: number;
  topCampanhas: { codigo: string; anunciante: string; tipo: string; gastoCentavos: number }[];
  cnpjPendentes: string[]; // códigos de anunciantes com consulta de CNPJ pendente (conferência manual)
}

export async function anunciosOperador(agora: Date = new Date()): Promise<PainelAnuncios> {
  const inicioMes = inicioMesSP(agora);
  const [porStatusRows, fila, recargas, custodia, receita, top, cnpjPend] = await Promise.all([
    prisma.anunciante.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.anuncioCriativo.findMany({ where: { status: "EM_ANALISE" }, include: { anunciante: true }, orderBy: { updatedAt: "asc" }, take: 50 }),
    prisma.anuncioRecarga.findMany({ where: { estado: "REVISAO" }, include: { anunciante: true }, orderBy: { criadaEm: "asc" }, take: 50 }),
    prisma.anuncioLancamento.aggregate({ _sum: { valorCentavos: true } }),
    prisma.anuncioLancamento.aggregate({ _sum: { valorCentavos: true }, where: { tipo: { in: ["DEBITO_CLIQUE", "DEBITO_MENSAL"] }, createdAt: { gte: inicioMes } } }),
    prisma.anuncioMetricaDia.groupBy({ by: ["campanhaId"], where: { dia: { gte: diaSaoPaulo(new Date(agora.getTime() - 30 * 86400000)) } }, _sum: { gastoCentavos: true }, orderBy: { _sum: { gastoCentavos: "desc" } }, take: 10 }),
    prisma.anunciante.findMany({ where: { cnpjConsultaPendente: true }, select: { codigo: true }, take: 50 }),
  ]);
  const campanhas = top.length ? await prisma.anuncioCampanha.findMany({ where: { id: { in: top.map((t) => t.campanhaId) } }, include: { anunciante: true } }) : [];
  const campById = new Map(campanhas.map((c) => [c.id, c]));
  return {
    estado: estadoAnuncios(),
    porStatus: porStatusRows.map((r) => ({ status: r.status, total: r._count._all })),
    filaCriativos: fila.map((c) => ({ criativoId: c.id, codigo: c.codigo, anunciante: c.anunciante.codigo, titulo: c.titulo, texto: c.texto, temLogo: !!c.logoTamanho, motivo: c.motivo })),
    recargasRevisao: recargas.map((r) => ({ anunciante: r.anunciante.codigo, valorCentavos: r.valorCentavos, criadaEm: r.criadaEm.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) })),
    saldoCustodiaCentavos: custodia._sum.valorCentavos ?? 0,
    receitaMesCentavos: Math.abs(receita._sum.valorCentavos ?? 0),
    topCampanhas: top.map((t) => {
      const c = campById.get(t.campanhaId);
      return { codigo: c?.codigo ?? t.campanhaId, anunciante: c?.anunciante.codigo ?? "?", tipo: c?.tipo ?? "?", gastoCentavos: t._sum.gastoCentavos ?? 0 };
    }).filter((x) => x.gastoCentavos > 0),
    cnpjPendentes: cnpjPend.map((a) => a.codigo),
  };
}

function inicioMesSP(agora: Date): Date {
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(agora);
  const ano = Number(partes.find((p) => p.type === "year")!.value);
  const mes = Number(partes.find((p) => p.type === "month")!.value);
  return new Date(Date.UTC(ano, mes - 1, 1, 3, 0, 0));
}

/** Suspende um anunciante: status SUSPENSO e pausa todas as campanhas ativas/sem saldo. */
export async function suspenderAnunciante(anuncianteId: string): Promise<{ ok: boolean }> {
  return prisma.$transaction(async (tx) => {
    const a = await tx.anunciante.findUnique({ where: { id: anuncianteId } });
    if (!a) return { ok: false };
    await tx.anunciante.update({ where: { id: anuncianteId }, data: { status: "SUSPENSO" } });
    await tx.anuncioCampanha.updateMany({ where: { anuncianteId, status: { in: ["ATIVA", "SEM_SALDO"] } }, data: { status: "PAUSADA" } });
    return { ok: true };
  });
}

/** Reativa um anunciante suspenso (volta a ATIVO; as campanhas pausadas precisam ser reativadas por ele). */
export async function reativarAnunciante(anuncianteId: string): Promise<{ ok: boolean }> {
  const r = await prisma.anunciante.updateMany({ where: { id: anuncianteId, status: "SUSPENSO" }, data: { status: "ATIVO" } });
  return { ok: r.count > 0 };
}

/** Ajuste/estorno manual de saldo (devolução de saldo não usado, correção). `referencia` torna idempotente. */
export async function ajustarSaldoManual(anuncianteId: string, deltaCentavos: number, motivo: string, estorno = false, referencia?: string | null) {
  return ajusteManual(anuncianteId, deltaCentavos, motivo, estorno, referencia);
}

export { labelCategoria };
