import { ImageResponse } from "next/og";
import { ogLayout, OG_SIZE, OG_CONTENT_TYPE } from "../../../lib/og";
import { getOficioAtivo } from "../../../oficios";
import { getQuantidade } from "../../../lib/quantidades";

// Prévia de compartilhamento da calculadora: nome do serviço/conta (fase 14, F03).
export const runtime = "nodejs";
export const alt = "Calculadora de obra — PedreirosBR";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function OgImage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const servico = getOficioAtivo().servicos.find((s) => s.slug === slug);
  const nome = servico?.nome ?? getQuantidade(slug)?.nome ?? "obra";
  return new ImageResponse(
    ogLayout({
      eyebrow: "Calculadora grátis",
      linhas: [`Calcule ${nome.toLowerCase()}`],
      subtitulo: "Materiais e mão de obra, sem cadastro.",
    }),
    { ...OG_SIZE },
  );
}
