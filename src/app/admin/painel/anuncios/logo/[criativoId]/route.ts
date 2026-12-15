import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../../../lib/db";
import { COOKIE_SESSAO, sessaoPainelValida } from "../../../../../../lib/metricas/painel-sessao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Prévia do logo do criativo para o operador moderar (qualquer status). Exige a sessão do painel. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ criativoId: string }> }) {
  if (!(await sessaoPainelValida(req.cookies.get(COOKIE_SESSAO)?.value))) return new NextResponse(null, { status: 404 });
  const { criativoId } = await ctx.params;
  const criativo = await prisma.anuncioCriativo.findUnique({ where: { id: criativoId }, select: { logo: true } });
  if (!criativo?.logo) return new NextResponse(null, { status: 404 });
  const body = Buffer.from(criativo.logo);
  return new NextResponse(body as unknown as BodyInit, {
    status: 200,
    headers: { "Content-Type": "image/webp", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Content-Length": String(body.length) },
  });
}
