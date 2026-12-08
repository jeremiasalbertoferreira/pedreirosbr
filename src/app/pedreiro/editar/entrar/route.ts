import { NextRequest, NextResponse } from "next/server";
import { consumirLinkEdicao, COOKIE_SESSAO, COOKIE_PATH } from "../../../../lib/perfil-publico/sessao";
import { perfilPublicoHabilitado } from "../../../../lib/perfil-publico/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Abre o link mágico: troca o token de uso único (?t=) por uma sessão curta num cookie httpOnly,
 * secure e sameSite=lax, e redireciona para a página de edição. Token inválido/vencido/usado cai
 * na própria página com um aviso, sem cookie.
 */
export async function GET(req: NextRequest) {
  const destino = new URL("/pedreiro/editar", req.url);
  if (!perfilPublicoHabilitado()) return NextResponse.redirect(new URL("/", req.url), 303);
  const token = req.nextUrl.searchParams.get("t") ?? "";
  const sessao = await consumirLinkEdicao(token);
  if (!sessao) {
    destino.searchParams.set("erro", "Link inválido ou expirado. Envie EDITAR PERFIL de novo pelo WhatsApp.");
    return NextResponse.redirect(destino, 303);
  }
  const resp = NextResponse.redirect(destino, 303);
  resp.cookies.set(COOKIE_SESSAO, sessao.cookie, {
    httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: sessao.maxAgeSeg,
  });
  return resp;
}
