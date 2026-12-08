import { NextResponse } from "next/server";
import { buscarFotoParaServir } from "../../../../../lib/perfil-publico/fotos";
import { slugPerfilValido } from "../../../../../lib/perfil-publico/slug";

export const runtime = "nodejs";
// Lida em runtime: a flag PORTFOLIO_ENABLED, o status de publicação e a aprovação valem na hora.
export const dynamic = "force-dynamic";

/**
 * Serve os bytes de uma foto do portfólio. 404 se o portfólio estiver desligado, o perfil não
 * estiver publicado/ativo, o slug não bater ou a foto não estiver APROVADA. Só content-type de
 * imagem (gerado por nós, WebP) e cache curto (aprovação pode ser revogada).
 */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string; codigo: string }> }) {
  const { slug, codigo } = await ctx.params;
  const semCache = { "Cache-Control": "no-store" };
  if (!slugPerfilValido(slug) || !/^[a-z0-9]{4,16}$/.test(codigo)) {
    return new NextResponse("Not found", { status: 404, headers: semCache });
  }
  const foto = await buscarFotoParaServir(slug, codigo);
  // Removida/despublicada/flag off → 404, sem reaproveitar cache: a revogação pela moderação vale na hora.
  if (!foto) return new NextResponse("Not found", { status: 404, headers: semCache });
  // no-cache = o cache pode guardar, mas revalida com a origem em TODO acesso (que confere o estado).
  const base = {
    "Cache-Control": "no-cache, must-revalidate",
    ETag: foto.etag,
    "X-Content-Type-Options": "nosniff",
  };
  if (req.headers.get("if-none-match") === foto.etag) {
    return new NextResponse(null, { status: 304, headers: base });
  }
  return new NextResponse(new Uint8Array(foto.bytes), {
    status: 200,
    headers: { ...base, "Content-Type": foto.contentType, "Content-Length": String(foto.bytes.length) },
  });
}
