import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { SITE_URL } from "../../../../oficios";
import { encerrarSessaoAnunciante, COOKIE_SESSAO, COOKIE_PATH } from "../../../../lib/anuncios/sessao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const cookieStore = await cookies();
  await encerrarSessaoAnunciante(cookieStore.get(COOKIE_SESSAO)?.value);
  const res = NextResponse.redirect(`${SITE_URL}/anuncie`, 303);
  res.cookies.set(COOKIE_SESSAO, "", { httpOnly: true, secure: true, sameSite: "lax", path: COOKIE_PATH, maxAge: 0 });
  return res;
}
