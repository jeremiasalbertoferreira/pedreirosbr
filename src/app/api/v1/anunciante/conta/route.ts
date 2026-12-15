import { NextRequest } from "next/server";
import { responderApi } from "../../../../../lib/anuncios/api-http";
import { verConta } from "../../../../../lib/anuncios/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return responderApi(req, { escopo: "leitura", escrita: false }, (ctx) => verConta(ctx));
}
