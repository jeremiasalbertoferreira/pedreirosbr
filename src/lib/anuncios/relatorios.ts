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
