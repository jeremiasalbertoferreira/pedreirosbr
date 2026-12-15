import { NextRequest, NextResponse } from "next/server";
import { limitarPorIp } from "../../../../lib/public-request";
import { adsHabilitado } from "../../../../lib/anuncios/config";
import { iniciarEntrada } from "../../../../lib/anuncios/anunciante";
import { paginaHtml, esc, BOTAO } from "../../../../lib/anuncios/html";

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

export async function POST(req: NextRequest) {
  if (!adsHabilitado()) return NextResponse.redirect(new URL("/anuncie", req.url), 303);
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  if (!(await limitarPorIp(req, "anuncio-entrar", 10))) return NextResponse.redirect(new URL("/anuncie/entrar", req.url), 303);
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.redirect(new URL("/anuncie/entrar", req.url), 303); }
  const { linkConfirmacao } = await iniciarEntrada(String(form.get("identificador") ?? ""));
  // Resposta NEUTRA: não revela se existe conta.
  return paginaHtml("Acesso por WhatsApp", `<h1>Acesso por WhatsApp</h1>`
    + `<p>Se este CNPJ/WhatsApp tiver uma conta de anunciante, abra o WhatsApp do responsável e envie a mensagem para o nosso número oficial. Você receberá, na mesma conversa, o link de acesso ao painel.</p>`
    + `<p><a href="${esc(linkConfirmacao)}"><button type="button" ${BOTAO}>Abrir WhatsApp</button></a></p>`);
}
