import { NextRequest } from "next/server";
import { responderApi } from "../../../../../../lib/anuncios/api-http";
import { verProposta } from "../../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return responderApi(req, { escopo: "leitura", escrita: false }, (c) => verProposta(c, { id }));
}
