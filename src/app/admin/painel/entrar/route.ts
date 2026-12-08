import { NextRequest, NextResponse } from "next/server";
import { consumirLinkPainel, linkPainelValido, COOKIE_SESSAO, COOKIE_PATH } from "../../../../lib/metricas/painel-sessao";
import { limitarPorIp } from "../../../../lib/public-request";
import { SITE_URL } from "../../../../oficios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Abertura do link mágico do painel em DOIS passos (igual ao perfil), para um preview automático (GET)
 * não gastar o único uso do token:
 *  - GET  mostra uma confirmação com botão; NÃO consome o token.
 *  - POST (do botão) confere origem e limite, consome o token, abre a sessão num cookie httpOnly e
 *    redireciona para o painel. Sempre pela origem pública canônica (SITE_URL).
 */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function pagina(titulo: string, corpoHtml: string): NextResponse {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<meta name="robots" content="noindex, nofollow"><title>${esc(titulo)} | PedreirosBR</title></head>`
    + `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5">`
    + corpoHtml + `</body></html>`;
  return new NextResponse(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" } });
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("t") ?? "";
  if (!(await linkPainelValido(token))) {
    return pagina("Link inválido", `<h1>Link inválido ou expirado</h1><p>Envie PAINEL de novo pelo WhatsApp do operador para pegar um link novo.</p>`);
  }
  const acao = `${SITE_URL}/admin/painel/entrar`;
  return pagina(
    "Entrar no painel",
    `<h1>Painel do operador</h1>`
    + `<p>Clique no botão para abrir o painel (sessão de 30 minutos). O link é de uso único.</p>`
    + `<form method="post" action="${esc(acao)}">`
    + `<input type="hidden" name="t" value="${esc(token)}">`
    + `<button type="submit" style="min-height:3rem;padding:0.75rem 1.25rem;border:0;border-radius:0.75rem;background:#ea580c;color:#fff;font-weight:700;font-size:1rem;cursor:pointer">Abrir painel</button>`
    + `</form>`,
  );
}

function origemValida(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const o = new URL(origin);
    return o.origin === req.nextUrl.origin || o.hostname === "pedreirosbr.com.br" || o.hostname === "www.pedreirosbr.com.br";
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  if (!(await limitarPorIp(req, "painel-entrar", 10))) return NextResponse.json({ ok: false, motivo: "limite" }, { status: 429 });
  let token = "";
  try {
    const form = await req.formData();
    token = String(form.get("t") ?? "");
  } catch {
    token = "";
  }
  const destino = new URL("/admin/painel", SITE_URL);
  const sessao = await consumirLinkPainel(token);
  if (!sessao) return NextResponse.redirect(new URL("/admin/painel/entrar", SITE_URL), 303);
  const resp = NextResponse.redirect(destino, 303);
  resp.cookies.set(COOKIE_SESSAO, sessao.cookie, {
    httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: sessao.maxAgeSeg,
  });
  return resp;
}
