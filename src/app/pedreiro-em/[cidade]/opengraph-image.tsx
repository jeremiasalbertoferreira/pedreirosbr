import { ImageResponse } from "next/og";
import { ogLayout, OG_SIZE, OG_CONTENT_TYPE } from "../../../lib/og";
import { getCidade } from "../../../lib/data/cidades";
import { getUF } from "../../../lib/data/ufs";

// Prévia de compartilhamento da página de cidade: nome da cidade + faixa da diária estimada (fase 14, F03).
export const runtime = "nodejs";
export const alt = "Pedreiro na sua cidade — PedreirosBR";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function OgImage({ params }: { params: Promise<{ cidade: string }> }) {
  const { cidade } = await params;
  const c = getCidade(cidade);
  if (!c) {
    return new ImageResponse(ogLayout({ linhas: ["Pedreiro na sua cidade"], subtitulo: "Calcule sua obra, grátis." }), { ...OG_SIZE });
  }
  const uf = getUF(c.uf);
  const diariaMin = Math.round(180 * uf.multiplicadorMaoDeObra);
  const diariaMax = Math.round(280 * uf.multiplicadorMaoDeObra);
  return new ImageResponse(
    ogLayout({
      eyebrow: `Diária estimada · ${c.uf}`,
      linhas: [`Pedreiro em ${c.nome}`],
      destaque: `R$ ${diariaMin} a R$ ${diariaMax}`,
      subtitulo: "Estimativa por estado. Calcule sua obra, grátis.",
    }),
    { ...OG_SIZE },
  );
}
