import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../lib/db";
import { lerConfigMonetizacao } from "../../../../lib/monetizacao/config";
import { sanitizarEventoTrafego } from "../../../../lib/monetizacao/trafego";
import { corpoPublico, limitarPorIp } from "../../../../lib/public-request";

/**
 * Evento de medição de tráfego (origem, clique em afiliado, anúncio exibido).
 * Desligado (204, nada gravado) enquanto MEDICAO_ORIGEM_ENABLED não for "true" no ambiente em execução.
 * O navegador só chama depois do aceite do visitante; o servidor não grava IP nem identificador.
 */
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!lerConfigMonetizacao().medicao) return new NextResponse(null, { status: 204 });
  try {
    const evento = sanitizarEventoTrafego(await corpoPublico(req));
    if (!evento) return NextResponse.json({ ok: false }, { status: 400 });
    // Teto por origem: o IP só entra na chave do limite, gravada como hash (mesmo mecanismo das outras rotas públicas).
    if (!(await limitarPorIp(req, "trafego", 240))) return NextResponse.json({ ok: false }, { status: 429 });
    await prisma.eventoTrafego.create({ data: evento });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
}
