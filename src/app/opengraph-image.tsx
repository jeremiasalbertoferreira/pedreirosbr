import { ImageResponse } from "next/og";
import { ogLayout, OG_SIZE, OG_CONTENT_TYPE } from "../lib/og";

// Imagem de compartilhamento (WhatsApp/redes) da home — antes o link saía sem prévia (fase 14, F03).
export const runtime = "nodejs";
export const alt = "PedreirosBR — Calcule sua obra, grátis";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default function OgImage() {
  return new ImageResponse(
    ogLayout({
      linhas: ["Calcule sua obra,"],
      destaque: "grátis.",
      subtitulo: "Materiais e mão de obra, com referências por estado.",
    }),
    { ...OG_SIZE },
  );
}
