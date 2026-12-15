import { NextRequest } from "next/server";
import { responderApi, corpoDaRequisicao } from "../../../../../lib/anuncios/api-http";
import { listarCampanhas, acaoCriarCampanha } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) => listarCampanhas(ctx));
}

export function POST(req: NextRequest) {
  return responderApi(req, { escopo: "gestao", escrita: true }, async (ctx, r) => acaoCriarCampanha(ctx, await corpoDaRequisicao(r)));
}
