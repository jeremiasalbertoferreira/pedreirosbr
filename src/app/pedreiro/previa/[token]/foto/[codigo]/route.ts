import { NextResponse } from "next/server";
import { resolverPrevia } from "../../../../../../lib/perfil-publico/previa";
import { buscarFotoPreviaPerfil } from "../../../../../../lib/perfil-publico/fotos";

export const runtime = "nodejs";
// Prévia privada: lida em runtime, nunca cacheada, nunca indexada.
export const dynamic = "force-dynamic";

/**
 * Serve as fotos APROVADAS do rascunho na PRÉVIA PRIVADA (fase 8). A autorização é o próprio token da
 * prévia (uso limitado, hash), que resolve o professionalId; só aí servimos a foto aprovada dele,
 * independentemente de o perfil estar publicado. 404 em qualquer outro caso. Sem cache.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string; codigo: string }> }) {
  const { token, codigo } = await ctx.params;
  const semCache = { "Cache-Control": "no-store" };
  if (!/^[a-z0-9]{4,16}$/.test(codigo)) return new NextResponse("Not found", { status: 404, headers: semCache });
  const professionalId = await resolverPrevia(token);
  if (!professionalId) return new NextResponse("Not found", { status: 404, headers: semCache });
  const foto = await buscarFotoPreviaPerfil(professionalId, codigo);
  if (!foto) return new NextResponse("Not found", { status: 404, headers: semCache });
  return new NextResponse(new Uint8Array(foto.bytes), {
    status: 200,
    headers: { ...semCache, "Content-Type": foto.contentType, "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" },
  });
}
