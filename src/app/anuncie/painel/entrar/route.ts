import { NextRequest, NextResponse } from "next/server";
import { limitarPorIp } from "../../../../lib/public-request";
import { SITE_URL } from "../../../../oficios";
import { consumirLoginAnunciante, linkLoginValido, COOKIE_SESSAO, COOKIE_PATH } from "../../../../lib/anuncios/sessao";
import { paginaHtml, esc, BOTAO } from "../../../../lib/anuncios/html";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function origemValida(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const o = new URL(origin);
    return o.origin === req.nextUrl.origin || o.hostname === "pedreirosbr.com.br" || o.hostname === "www.pedreirosbr.com.br";
  } catch { return false; }
}

/** GET mostra o botão (não consome o token); POST consome e abre a sessão. */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("t") ?? "";
  if (!(await linkLoginValido(token))) {
    return paginaHtml("Link inválido", `<h1>Link inválido ou expirado</h1><p>Peça um novo acesso em <a href="${SITE_URL}/anuncie/entrar">Entrar</a>.</p>`);
  }
  const acao = `${SITE_URL}/anuncie/painel/entrar`;
  return paginaHtml("Entrar no painel", `<h1>Painel do anunciante</h1>`
    + `<p>Clique para abrir o painel (sessão de 2 horas). O link é de uso único.</p>`
    + `<form method="post" action="${esc(acao)}"><input type="hidden" name="t" value="${esc(token)}">`
    + `<button type="submit" ${BOTAO}>Abrir painel</button></form>`);
}

export async function POST(req: NextRequest) {
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  if (!(await limitarPorIp(req, "anuncio-painel-entrar", 10))) return NextResponse.json({ ok: false, motivo: "limite" }, { status: 429 });
  let token = "";
  try { token = String((await req.formData()).get("t") ?? ""); } catch { /* vazio */ }
  const sessao = await consumirLoginAnunciante(token);
  if (!sessao) return paginaHtml("Link inválido", `<h1>Link inválido ou expirado</h1><p>Peça um novo acesso em <a href="${SITE_URL}/anuncie/entrar">Entrar</a>.</p>`);
  const res = NextResponse.redirect(`${SITE_URL}/anuncie/painel`, 303);
  res.cookies.set(COOKIE_SESSAO, sessao.cookie, { httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: sessao.maxAgeSeg });
  return res;
}
