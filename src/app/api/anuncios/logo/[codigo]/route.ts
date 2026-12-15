import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../../lib/db";
import { adsHabilitado } from "../../../../../lib/anuncios/config";

export const runtime = "nodejs";

/** Logo do criativo (WebP). Rota própria, cacheável. Só serve de criativo APROVADO com a flag ligada. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ codigo: string }> }) {
  if (!adsHabilitado()) return new NextResponse(null, { status: 404 });
  const { codigo } = await ctx.params;
  if (!/^[a-f0-9]{6,32}$/.test(codigo)) return new NextResponse(null, { status: 404 });
  const criativo = await prisma.anuncioCriativo.findUnique({ where: { codigo }, select: { logo: true, status: true } });
  if (!criativo || !criativo.logo || criativo.status !== "APROVADO") return new NextResponse(null, { status: 404 });
  const body = Buffer.from(criativo.logo);
  return new NextResponse(body as unknown as BodyInit, {
    status: 200,
    headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=3600", "Content-Length": String(body.length) },
  });
}
