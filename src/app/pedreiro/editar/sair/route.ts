import { NextRequest, NextResponse } from "next/server";
import { COOKIE_SESSAO, COOKIE_PATH, encerrarSessao } from "../../../../lib/perfil-publico/sessao";
import { SITE_URL } from "../../../../oficios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

/** Encerra a sessão de edição (logout). Apaga a sessão no banco e o cookie. Protegido contra CSRF. */
export async function POST(req: NextRequest) {
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  const cookie = req.cookies.get(COOKIE_SESSAO)?.value;
  await encerrarSessao(cookie);
  // Origem pública canônica (SITE_URL), nunca req.url (standalone vaza 0.0.0.0:3000 no Location).
  const resp = NextResponse.redirect(new URL("/pedreiro/editar", SITE_URL), 303);
  resp.cookies.set(COOKIE_SESSAO, "", { httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 0 });
  return resp;
}
