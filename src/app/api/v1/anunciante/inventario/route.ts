import { NextRequest } from "next/server";
import { responderApi } from "../../../../../lib/anuncios/api-http";
import { verInventario } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) =>
    verInventario(ctx, { cidade: req.nextUrl.searchParams.get("cidade"), servico: req.nextUrl.searchParams.get("servico") }));
}
