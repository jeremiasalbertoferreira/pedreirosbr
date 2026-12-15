import { NextRequest } from "next/server";
import { responderApi, corpoDaRequisicao } from "../../../../../lib/anuncios/api-http";
import { listarCriativos, acaoCriarCriativo } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) => listarCriativos(ctx));
}

export function POST(req: NextRequest) {
  return responderApi(req, { escopo: "gestao", escrita: true }, async (ctx, r) => acaoCriarCriativo(ctx, await corpoDaRequisicao(r)));
}
