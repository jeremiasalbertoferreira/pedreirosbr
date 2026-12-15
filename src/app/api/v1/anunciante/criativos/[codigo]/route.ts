import { NextRequest } from "next/server";
import { responderApi, corpoDaRequisicao } from "../../../../../../lib/anuncios/api-http";
import { acaoAlterarCriativo } from "../../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await ctx.params;
  return responderApi(req, { escopo: "gestao", escrita: true }, async (c, r) => acaoAlterarCriativo(c, codigo, await corpoDaRequisicao(r)));
}
