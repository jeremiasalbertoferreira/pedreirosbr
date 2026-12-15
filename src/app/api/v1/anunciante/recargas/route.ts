import { NextRequest } from "next/server";
import { responderApi, corpoDaRequisicao } from "../../../../../lib/anuncios/api-http";
import { listarRecargas, acaoCriarRecarga } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) => listarRecargas(ctx));
}

export function POST(req: NextRequest) {
  return responderApi(req, { escopo: "gestao", escrita: true }, async (ctx, r) => acaoCriarRecarga(ctx, await corpoDaRequisicao(r)));
}
