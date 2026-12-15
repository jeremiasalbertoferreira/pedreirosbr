import { NextRequest, NextResponse } from "next/server";
import { SITE_URL } from "../../../../oficios";
import { sessaoAnunciante, encerrarSessaoAnunciante, COOKIE_SESSAO, COOKIE_PATH } from "../../../../lib/anuncios/sessao";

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

export async function POST(req: NextRequest) {
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  const cookie = req.cookies.get(COOKIE_SESSAO)?.value;
  const sessao = await sessaoAnunciante(cookie);
  // CSRF: só encerra com o token da própria sessão (evita logout forçado por terceiro).
  let csrf = "";
  try { csrf = String((await req.formData()).get("csrf") ?? ""); } catch { /* vazio */ }
  if (sessao && csrf !== sessao.csrf) return NextResponse.json({ ok: false, motivo: "csrf" }, { status: 403 });
  await encerrarSessaoAnunciante(cookie);
  const res = NextResponse.redirect(`${SITE_URL}/anuncie`, 303);
  res.cookies.set(COOKIE_SESSAO, "", { httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 0 });
  return res;
}
