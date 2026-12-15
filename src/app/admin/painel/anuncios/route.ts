import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "../../../../lib/db";
import { SITE_URL } from "../../../../oficios";
import { COOKIE_SESSAO, sessaoPainelValida } from "../../../../lib/metricas/painel-sessao";
import { aprovarCriativoOperador, reprovarCriativoOperador } from "../../../../lib/anuncios/criativos";
import { suspenderAnunciante, reativarAnunciante, ajustarSaldoManual } from "../../../../lib/anuncios/operador";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function origemValida(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const o = new URL(origin);
    return o.origin === req.nextUrl.origin || o.hostname === "pedreirosbr.com.br" || o.hostname === "www.pedreirosbr.com.br";
  } catch { return false; }
}

const voltar = () => NextResponse.redirect(`${SITE_URL}/admin/painel`, 303);

/** Ações de moderação de anúncios pelo operador (mesma sessão do painel + conferência de origem). */
export async function POST(req: NextRequest) {
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  const cookieStore = await cookies();
  if (!(await sessaoPainelValida(cookieStore.get(COOKIE_SESSAO)?.value))) return NextResponse.json({ ok: false }, { status: 403 });
  let form: FormData;
  try { form = await req.formData(); } catch { return voltar(); }
  const g = (k: string) => String(form.get(k) ?? "");
  const acao = g("acao");

  if (acao === "aprovar-criativo") { await aprovarCriativoOperador(g("criativoId")); return voltar(); }
  if (acao === "reprovar-criativo") { await reprovarCriativoOperador(g("criativoId"), g("motivo") || "Reprovado pelo operador."); return voltar(); }

  // Ações por código público do anunciante (suspender / reativar / ajustar saldo / devolver saldo).
  if (["suspender", "reativar", "ajustar", "devolver"].includes(acao)) {
    const anunciante = await prisma.anunciante.findUnique({ where: { codigo: g("codigo") } });
    if (!anunciante) return voltar();
    // Referência idempotente do formulário (anti-duplo-envio) para as operações financeiras manuais.
    const ref = g("ref") ? `op:${g("ref")}` : null;
    if (acao === "suspender") await suspenderAnunciante(anunciante.id);
    else if (acao === "reativar") await reativarAnunciante(anunciante.id);
    else if (acao === "ajustar") {
      const centavos = Math.round(Number(g("valorReais")) * 100);
      if (Number.isFinite(centavos) && centavos !== 0) await ajustarSaldoManual(anunciante.id, centavos, g("motivo") || "Ajuste do operador", false, ref);
    } else if (acao === "devolver") {
      const centavos = Math.round(Number(g("valorReais")) * 100);
      if (Number.isFinite(centavos) && centavos > 0) await ajustarSaldoManual(anunciante.id, -centavos, g("motivo") || "Devolução de saldo", true, ref);
    }
    return voltar();
  }
  return voltar();
}
