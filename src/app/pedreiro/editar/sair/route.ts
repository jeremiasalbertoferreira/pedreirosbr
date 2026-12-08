import { NextRequest, NextResponse } from "next/server";
import { COOKIE_SESSAO, COOKIE_PATH, encerrarSessao } from "../../../../lib/perfil-publico/sessao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Encerra a sessão de edição (logout). Apaga a sessão no banco e o cookie. */
export async function POST(req: NextRequest) {
  const cookie = req.cookies.get(COOKIE_SESSAO)?.value;
  await encerrarSessao(cookie);
  const resp = NextResponse.redirect(new URL("/pedreiro/editar", req.url), 303);
  resp.cookies.set(COOKIE_SESSAO, "", { httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 0 });
  return resp;
}
