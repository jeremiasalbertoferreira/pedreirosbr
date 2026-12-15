import { NextRequest } from "next/server";
import { responderApi } from "../../../../../lib/anuncios/api-http";
import { estimarAlcance } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) =>
    estimarAlcance(ctx, { posicao: sp.get("posicao") ?? undefined, cidade: sp.get("cidade"), servico: sp.get("servico") }));
}
