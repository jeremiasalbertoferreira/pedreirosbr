import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { prisma } from "../../../../lib/db";
import { buscarPerfilPublico, FILTRO_PERFIL_PUBLICO } from "../../../../lib/perfil-publico/dados";
import { svgCartaoAnuncio } from "../../../../lib/perfil-publico/anuncio";
import { registrarEventoNegocio } from "../../../../lib/metricas/eventos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cartão (imagem PNG) do anúncio pronto do pedreiro (fase 10): nome, ofícios e cidade. NUNCA o telefone.
 * Gerado no servidor a partir de um SVG determinístico (sem rede), rasterizado com sharp. Só para perfil
 * PUBLICADO; caso contrário, 404. noindex via X-Robots-Tag.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) return NextResponse.json({ ok: false }, { status: 404 });
  const svg = svgCartaoAnuncio({
    nome: p.nome,
    oficios: p.oficios.length ? p.oficios : [p.oficio],
    cidade: p.cidade ? `${p.cidade.nome}/${p.cidade.uf}` : null,
  });
  try {
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    // Uso do anúncio (fase 10): registra link_pedreiro_gerado ao baixar o cartão. Telemetria (nunca quebra).
    const dono = await prisma.professional.findFirst({ where: { ...FILTRO_PERFIL_PUBLICO, slug }, select: { id: true, territorySlug: true } });
    if (dono) await registrarEventoNegocio({ tipo: "link_pedreiro_gerado", territorySlug: dono.territorySlug, professionalId: dono.id });
    return new NextResponse(new Uint8Array(png), {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=300",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
