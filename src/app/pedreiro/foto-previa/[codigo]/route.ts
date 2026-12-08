import { NextResponse } from "next/server";
import { buscarFotoPrevia } from "../../../../lib/perfil-publico/fotos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Prévia PRIVADA de uma foto para o operador moderar ANTES de aprovar. Exige o token da prévia (?t=),
 * guardado só em hash, dentro da validade (72 h). Serve a foto mesmo PENDENTE — é como o operador
 * confere rosto/endereço antes de publicar. Nunca é cacheada (no-store) nem indexável (noindex);
 * a foto pendente continua 404 na rota pública.
 */
export async function GET(req: Request, ctx: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await ctx.params;
  const headers = { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff" };
  if (!/^[a-z0-9]{4,16}$/.test(codigo)) return new NextResponse("Not found", { status: 404, headers });
  const token = new URL(req.url).searchParams.get("t") ?? "";
  const foto = await buscarFotoPrevia(codigo, token);
  if (!foto) return new NextResponse("Not found", { status: 404, headers });
  return new NextResponse(new Uint8Array(foto.bytes), {
    status: 200,
    headers: { ...headers, "Content-Type": foto.contentType, "Content-Length": String(foto.bytes.length) },
  });
}
