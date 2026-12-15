import { NextRequest } from "next/server";
import { responderApi, corpoDaRequisicao } from "../../../../../../lib/anuncios/api-http";
import { verCampanha, acaoAlterarCampanha } from "../../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await ctx.params;
  return responderApi(req, { escopo: "leitura", escrita: false }, (c) => verCampanha(c, codigo));
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await ctx.params;
  return responderApi(req, { escopo: "gestao", escrita: true }, async (c, r) => acaoAlterarCampanha(c, codigo, await corpoDaRequisicao(r)));
}
