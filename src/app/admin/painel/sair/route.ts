import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { COOKIE_SESSAO, COOKIE_PATH, encerrarSessaoPainel } from "../../../../lib/metricas/painel-sessao";
import { SITE_URL } from "../../../../oficios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Logout do painel: encerra a sessão e apaga o cookie. */
export async function POST() {
  const cookieStore = await cookies();
  await encerrarSessaoPainel(cookieStore.get(COOKIE_SESSAO)?.value);
  const resp = NextResponse.redirect(new URL("/admin/painel/entrar", SITE_URL), 303);
  resp.cookies.set(COOKIE_SESSAO, "", { httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 0 });
  return resp;
}

export async function GET() {
  return POST();
}
