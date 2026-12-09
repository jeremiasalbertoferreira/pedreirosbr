import { NextRequest, NextResponse } from "next/server";
import { consumirLinkEdicao, linkEdicaoValido, COOKIE_SESSAO, COOKIE_PATH } from "../../../../lib/perfil-publico/sessao";
import { perfilPublicoHabilitado } from "../../../../lib/perfil-publico/config";
import { limitarPorIp } from "../../../../lib/public-request";
import { SITE_URL } from "../../../../oficios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Abertura do link mágico em DOIS passos, para um preview automático (que faz GET ao URL) não gastar
 * o único uso do token:
 *  - GET  mostra uma página de confirmação com um botão; NÃO consome o token.
 *  - POST (do botão) confere a origem e o limite de requisições, consome o token, abre a sessão num
 *    cookie httpOnly/secure/sameSite=lax e redireciona para a edição.
 *
 * URLs sempre pela origem pública canônica (SITE_URL), nunca req.url (standalone vaza 0.0.0.0:3000).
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

/** Botão (link) que já abre o WhatsApp com a mensagem pronta para pedir um link novo (fase 14, F17). */
function botaoPedirLink(): string {
  const numero = process.env.WHATSAPP_PUBLIC_NUMBER ?? "5511952133575";
  const href = `https://wa.me/${numero}?text=${encodeURIComponent("EDITAR PERFIL")}`;
  return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;min-height:3rem;align-items:center;padding:0.75rem 1.25rem;border-radius:0.75rem;background:#15803d;color:#fff;font-weight:700;font-size:1rem;text-decoration:none">Abrir WhatsApp e pedir o link</a>`;
}

export async function GET(req: NextRequest) {
  if (!perfilPublicoHabilitado()) return NextResponse.redirect(new URL("/", SITE_URL), 303);
  const token = req.nextUrl.searchParams.get("t") ?? "";
  if (!(await linkEdicaoValido(token))) {
    return pagina(
      "Link inválido",
      `<h1>Link inválido ou expirado</h1>`
      + `<p>O link para abrir a edição vale por 30 minutos e é de uso único. O seu venceu ou já foi usado. Peça um novo pelo WhatsApp cadastrado.</p>`
      + `<p style="margin-top:1rem">${botaoPedirLink()}</p>`,
    );
  }
  const acao = `${SITE_URL}/pedreiro/editar/entrar`;
  return pagina(
    "Entrar na edição do perfil",
    `<h1>Editar seu perfil</h1>`
    + `<p>Clique no botão para abrir sua sessão de edição. Depois de aberta, a sessão dura 2 horas. Este link é de uso único e vale por 30 minutos.</p>`
    + `<form method="post" action="${esc(acao)}">`
    + `<input type="hidden" name="t" value="${esc(token)}">`
    + `<button type="submit" style="min-height:3rem;padding:0.75rem 1.25rem;border:0;border-radius:0.75rem;background:#C2410C;color:#fff;font-weight:700;font-size:1rem;cursor:pointer">Abrir edição do perfil</button>`
    + `</form>`,
  );
}

/** Confere a origem do pedido (anti-CSRF), além do cookie sameSite=lax. */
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
  if (!perfilPublicoHabilitado()) return NextResponse.json({ ok: false }, { status: 404 });
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  if (!(await limitarPorIp(req, "edit-entrar", 10))) return NextResponse.json({ ok: false, motivo: "limite" }, { status: 429 });
  let token = "";
  try {
    const form = await req.formData();
    token = String(form.get("t") ?? "");
  } catch {
    token = "";
  }
  const destino = new URL("/pedreiro/editar", SITE_URL);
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
