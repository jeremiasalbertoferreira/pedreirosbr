import { NextRequest } from "next/server";
import { responderApi } from "../../../../../lib/anuncios/api-http";
import { relatorio } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) =>
    relatorio(ctx, { de: sp.get("de") ?? undefined, ate: sp.get("ate") ?? undefined, agrupar: sp.get("agrupar") ?? undefined }));
}
