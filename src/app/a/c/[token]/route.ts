import { NextRequest, NextResponse } from "next/server";
import { adsHabilitado } from "../../../../lib/anuncios/config";
import { registrarClique } from "../../../../lib/anuncios/medicao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Redirect de clique assinado (fase 20). Valida o token, registra o clique (e a cobrança quando cabível) e
 * redireciona 302 ao destino. Token inválido/vencido/adulterado → volta para a home, sem cobrar.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const home = new URL("/", req.url);
  if (!adsHabilitado()) return NextResponse.redirect(home, 302);
  const { token } = await ctx.params;
  const r = await registrarClique(token, req);
  if (!r.destino) return NextResponse.redirect(home, 302);
  // Destino é https (site) ou wa.me (whatsapp), validado na moderação do criativo.
  try {
    const url = new URL(r.destino);
    if (url.protocol !== "https:") return NextResponse.redirect(home, 302);
    return NextResponse.redirect(url.toString(), 302);
  } catch {
    return NextResponse.redirect(home, 302);
  }
}
