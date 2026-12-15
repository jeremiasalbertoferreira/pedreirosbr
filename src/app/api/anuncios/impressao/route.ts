import { NextRequest, NextResponse } from "next/server";
import { lerCorpoLimitado } from "../../../../lib/webhook-security";
import { adsHabilitado } from "../../../../lib/anuncios/config";
import { registrarImpressao } from "../../../../lib/anuncios/medicao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Conta uma impressão (o cliente só chama quando a peça ficou ≥ 50% visível por 1 s). Dedup por token. */
export async function POST(req: NextRequest) {
  // 204 NÃO pode ter corpo (NextResponse.json com 204 lança): devolve sem corpo.
  if (!adsHabilitado()) return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  let token: unknown;
  try {
    const body = JSON.parse((await lerCorpoLimitado(req, 8192)).toString("utf8"));
    token = body?.token;
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const r = await registrarImpressao(token, req);
  return NextResponse.json({ ok: r.ok }, { headers: { "Cache-Control": "no-store" } });
}
