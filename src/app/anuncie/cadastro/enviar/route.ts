import { NextRequest, NextResponse } from "next/server";
import { limitarPorIp } from "../../../../lib/public-request";
import { SITE_URL } from "../../../../oficios";
import { adsHabilitado } from "../../../../lib/anuncios/config";
import { cadastrarAnunciante } from "../../../../lib/anuncios/anunciante";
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
  if (!(await limitarPorIp(req, "anuncio-cadastro", 8))) return NextResponse.redirect(new URL("/anuncie/cadastro?erro=limite", req.url), 303);
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.redirect(new URL("/anuncie/cadastro", req.url), 303); }
  const g = (k: string) => String(form.get(k) ?? "");
  const r = await cadastrarAnunciante({
    cnpj: g("cnpj"), razaoSocial: g("razaoSocial"), nomeExibicao: g("nomeExibicao"),
    site: g("site") || null, emailContato: g("emailContato"), whatsappResponsavel: g("whatsappResponsavel"),
    categoria: g("categoria"), aceiteTermos: form.get("aceiteTermos") === "1",
  });
  if (!r.ok) return NextResponse.redirect(new URL(`/anuncie/cadastro?erro=${encodeURIComponent(r.erro ?? "falha")}`, req.url), 303);

  // Resposta NEUTRA quando o CNPJ já tem conta (não revela).
  if (r.jaExiste) {
    return paginaHtml("Quase lá", `<h1>Quase lá</h1>`
      + `<p>Se este CNPJ já tiver uma conta, entre pelo WhatsApp do responsável em <a href="${SITE_URL}/anuncie/entrar">Entrar</a>.</p>`);
  }
  const revisao = r.emRevisao ? `<p style="color:#92400e">Não conseguimos consultar a situação do CNPJ agora; seu cadastro seguirá para conferência manual.</p>` : "";
  return paginaHtml("Confirme pelo WhatsApp", `<h1>Confirme pelo WhatsApp</h1>`
    + `<p>Falta um passo: abra o WhatsApp do responsável e envie a mensagem já preenchida para o nosso número oficial. Você receberá, na mesma conversa, o link de acesso ao painel.</p>`
    + revisao
    + `<p><a href="${esc(r.linkConfirmacao ?? "#")}"><button type="button" ${BOTAO}>Confirmar pelo WhatsApp</button></a></p>`
    + `<p style="font-size:0.9rem;color:#57534e">O link vale por 30 minutos e é de uso único.</p>`);
}
