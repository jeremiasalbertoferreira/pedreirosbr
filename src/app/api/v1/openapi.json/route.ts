import { NextResponse } from "next/server";
import { adsApiHabilitada } from "../../../../lib/anuncios/config";
import { documentoOpenApi } from "../../../../lib/anuncios/openapi";
import { corpoErro } from "../../../../lib/anuncios/erros";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAPI 3.1 público (sem segredo). Desligado → 404 "desligado". */
export function GET() {
  if (!adsApiHabilitada()) return NextResponse.json(corpoErro("desligado"), { status: 404, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(documentoOpenApi(), { headers: { "Cache-Control": "public, max-age=300" } });
}
