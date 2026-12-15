/**
 * Relatórios agregados do anunciante (fase 20): por campanha/posição/cidade a partir de AnuncioMetricaDia.
 * Sem PII. Reutilizável pelo painel e pela futura API.
 */
import { prisma } from "../db";
import { diaSaoPaulo } from "./config";

export interface LinhaRelatorio {
  campanhaCodigo: string;
  campanhaNome: string;
  posicao: string;
  cidadeSlug: string;
  impressoes: number;
  cliques: number;
  contatos: number;
  gastoCentavos: number;
  ctr: number;
  cpcMedioCentavos: number;
}

export interface Relatorio {
  dias: number;
  totalImpressoes: number;
  totalCliques: number;
  totalContatos: number;
  totalGastoCentavos: number;
  linhas: LinhaRelatorio[];
}

/** Relatório dos últimos `dias` (30 ou 90) para o anunciante. */
export async function relatorioAnunciante(anuncianteId: string, dias: 30 | 90 = 30): Promise<Relatorio> {
  const campanhas = await prisma.anuncioCampanha.findMany({ where: { anuncianteId }, select: { id: true, codigo: true, nome: true } });
  const porId = new Map(campanhas.map((c) => [c.id, c]));
  const desde = diaSaoPaulo(new Date(Date.now() - dias * 86400000));
  const metricas = campanhas.length
    ? await prisma.anuncioMetricaDia.groupBy({
        by: ["campanhaId", "posicao", "cidadeSlug"],
        where: { campanhaId: { in: campanhas.map((c) => c.id) }, dia: { gte: desde } },
        _sum: { impressoes: true, cliques: true, contatos: true, gastoCentavos: true },
      })
    : [];
  let totalImpressoes = 0, totalCliques = 0, totalContatos = 0, totalGastoCentavos = 0;
  const linhas: LinhaRelatorio[] = metricas.map((m) => {
    const imp = m._sum.impressoes ?? 0, cli = m._sum.cliques ?? 0, cont = m._sum.contatos ?? 0, gasto = m._sum.gastoCentavos ?? 0;
    totalImpressoes += imp; totalCliques += cli; totalContatos += cont; totalGastoCentavos += gasto;
    const c = porId.get(m.campanhaId);
    return {
      campanhaCodigo: c?.codigo ?? m.campanhaId, campanhaNome: c?.nome ?? "", posicao: m.posicao, cidadeSlug: m.cidadeSlug,
      impressoes: imp, cliques: cli, contatos: cont, gastoCentavos: gasto,
      ctr: imp > 0 ? cli / imp : 0, cpcMedioCentavos: cli > 0 ? Math.round(gasto / cli) : 0,
    };
  }).sort((a, b) => b.gastoCentavos - a.gastoCentavos || b.impressoes - a.impressoes);
  return { dias, totalImpressoes, totalCliques, totalContatos, totalGastoCentavos, linhas };
}

export type AgruparRelatorio = "dia" | "campanha" | "posicao" | "cidade";

export interface LinhaRelatorioApi {
  chave: string;
  impressoes: number;
  cliques: number;
  contatos: number;
  gastoCentavos: number;
  ctr: number;
  cpcMedioCentavos: number;
}

/**
 * Relatório para a API: janela [de, ate] (YYYY-MM-DD, America/Sao_Paulo) e dimensão de agrupamento. Sem PII;
 * só agregados de AnuncioMetricaDia das campanhas do anunciante. A campanha é identificada pelo código público.
 */
export async function relatorioApi(anuncianteId: string, opts: { de: string; ate: string; agrupar: AgruparRelatorio }): Promise<{ de: string; ate: string; agrupar: AgruparRelatorio; totalImpressoes: number; totalCliques: number; totalContatos: number; totalGastoCentavos: number; linhas: LinhaRelatorioApi[] }> {
  const campanhas = await prisma.anuncioCampanha.findMany({ where: { anuncianteId }, select: { id: true, codigo: true } });
  const codigoPorId = new Map(campanhas.map((c) => [c.id, c.codigo]));
  const metricas = campanhas.length
    ? await prisma.anuncioMetricaDia.findMany({
        where: { campanhaId: { in: campanhas.map((c) => c.id) }, dia: { gte: opts.de, lte: opts.ate } },
        select: { dia: true, campanhaId: true, posicao: true, cidadeSlug: true, impressoes: true, cliques: true, contatos: true, gastoCentavos: true },
      })
    : [];
  const mapa = new Map<string, { impressoes: number; cliques: number; contatos: number; gastoCentavos: number }>();
  let totalImpressoes = 0, totalCliques = 0, totalContatos = 0, totalGastoCentavos = 0;
  for (const m of metricas) {
    const chave = opts.agrupar === "dia" ? m.dia
      : opts.agrupar === "campanha" ? (codigoPorId.get(m.campanhaId) ?? m.campanhaId)
      : opts.agrupar === "posicao" ? m.posicao
      : (m.cidadeSlug || "(sem cidade)");
    const acc = mapa.get(chave) ?? { impressoes: 0, cliques: 0, contatos: 0, gastoCentavos: 0 };
    acc.impressoes += m.impressoes; acc.cliques += m.cliques; acc.contatos += m.contatos; acc.gastoCentavos += m.gastoCentavos;
    mapa.set(chave, acc);
    totalImpressoes += m.impressoes; totalCliques += m.cliques; totalContatos += m.contatos; totalGastoCentavos += m.gastoCentavos;
  }
  const linhas: LinhaRelatorioApi[] = [...mapa.entries()].map(([chave, v]) => ({
    chave, impressoes: v.impressoes, cliques: v.cliques, contatos: v.contatos, gastoCentavos: v.gastoCentavos,
    ctr: v.impressoes > 0 ? v.cliques / v.impressoes : 0,
    cpcMedioCentavos: v.cliques > 0 ? Math.round(v.gastoCentavos / v.cliques) : 0,
  })).sort((a, b) => b.gastoCentavos - a.gastoCentavos || b.impressoes - a.impressoes || (a.chave < b.chave ? -1 : 1));
  return { de: opts.de, ate: opts.ate, agrupar: opts.agrupar, totalImpressoes, totalCliques, totalContatos, totalGastoCentavos, linhas };
}
