import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "../../../../lib/db";
import { sessaoAnunciante, COOKIE_SESSAO } from "../../../../lib/anuncios/sessao";
import { diaSaoPaulo } from "../../../../lib/anuncios/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** CSV dos relatórios do anunciante: por dia, campanha, posição e cidade (impressões, cliques, contatos, gasto). */
export async function GET() {
  const cookieStore = await cookies();
  const sessao = await sessaoAnunciante(cookieStore.get(COOKIE_SESSAO)?.value);
  if (!sessao) return new NextResponse(null, { status: 404 });
  const campanhas = await prisma.anuncioCampanha.findMany({ where: { anuncianteId: sessao.anuncianteId }, select: { id: true, codigo: true, nome: true } });
  const porId = new Map(campanhas.map((c) => [c.id, c]));
  const desde = diaSaoPaulo(new Date(Date.now() - 90 * 86400000));
  const metricas = campanhas.length
    ? await prisma.anuncioMetricaDia.findMany({ where: { campanhaId: { in: campanhas.map((c) => c.id) }, dia: { gte: desde } }, orderBy: [{ dia: "desc" }, { campanhaId: "asc" }] })
    : [];
  const linhas = [["dia", "campanha", "codigo", "posicao", "cidade", "impressoes", "cliques", "contatos", "ctr", "gasto_centavos", "cpc_medio_centavos"]];
  for (const m of metricas) {
    const c = porId.get(m.campanhaId);
    const ctr = m.impressoes > 0 ? (m.cliques / m.impressoes).toFixed(4) : "0";
    const cpc = m.cliques > 0 ? Math.round(m.gastoCentavos / m.cliques) : 0;
    linhas.push([m.dia, (c?.nome ?? "").replace(/[",\n]/g, " "), c?.codigo ?? "", m.posicao, m.cidadeSlug, String(m.impressoes), String(m.cliques), String(m.contatos), ctr, String(m.gastoCentavos), String(cpc)]);
  }
  const csv = linhas.map((l) => l.map((v) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(",")).join("\n");
  return new NextResponse(csv, { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=relatorio-anuncios.csv", "Cache-Control": "no-store" } });
}
