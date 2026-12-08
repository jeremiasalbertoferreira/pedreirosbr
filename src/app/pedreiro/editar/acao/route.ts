import { NextRequest, NextResponse } from "next/server";
import { COOKIE_SESSAO, sessaoAtual } from "../../../../lib/perfil-publico/sessao";
import { perfilPublicoHabilitado, portfolioHabilitado } from "../../../../lib/perfil-publico/config";
import { limitar } from "../../../../lib/public-request";
import { lerCorpoLimitado } from "../../../../lib/webhook-security";
import { SITE_URL } from "../../../../oficios";
import {
  salvarBio, salvarServicos, salvarDisponibilidade, definirPublicacao,
  adicionarFotoUpload, removerFotoDoPerfil, type ResultadoAcao,
} from "../../../../lib/perfil-publico/edicao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
// Teto do corpo multipart inteiro: 6 MB da imagem + margem para o envelope (campos, limites, headers).
const MAX_CORPO_BYTES = MAX_UPLOAD_BYTES + 256 * 1024;

function voltar(ok: boolean, mensagem: string): NextResponse {
  // Origem pública canônica (SITE_URL), nunca req.url: no standalone req.url vaza 0.0.0.0:3000 no Location.
  const u = new URL("/pedreiro/editar", SITE_URL);
  u.searchParams.set(ok ? "ok" : "erro", mensagem.slice(0, 180));
  return NextResponse.redirect(u, 303);
}

/** CSRF: além do cookie sameSite=lax e do token no formulário, conferimos a origem do pedido. */
function origemValida(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false; // navegador sempre manda Origin em POST de formulário cross-check
  try {
    const o = new URL(origin);
    return o.origin === req.nextUrl.origin || o.hostname === "pedreirosbr.com.br" || o.hostname === "www.pedreirosbr.com.br";
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!perfilPublicoHabilitado()) return NextResponse.json({ ok: false }, { status: 404 });
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });

  const cookie = req.cookies.get(COOKIE_SESSAO)?.value;
  const sessao = await sessaoAtual(cookie);
  if (!sessao) return voltar(false, "Sua sessão expirou. Envie EDITAR PERFIL de novo pelo WhatsApp para pegar um link.");

  // Limite de requisições por sessão/profissional (RequestLimit): barra flood de ações.
  if (!(await limitar(`edit:${sessao.professionalId}`, 60, 10))) {
    return voltar(false, "Muitas alterações seguidas. Espere alguns minutos e tente de novo.");
  }

  // Limite do corpo lido em STREAMING, antes de materializar o multipart: corpo acima de 6 MB + margem
  // é cortado na leitura e responde 413, sem pressionar memória. Depois remontamos o FormData do buffer.
  let raw: Buffer;
  try {
    raw = await lerCorpoLimitado(req, MAX_CORPO_BYTES);
  } catch {
    return NextResponse.json({ ok: false, motivo: "muito_grande" }, { status: 413 });
  }
  let form: FormData;
  try {
    form = await new Request("http://local/pedreiro/editar/acao", {
      method: "POST",
      headers: { "content-type": req.headers.get("content-type") ?? "application/x-www-form-urlencoded" },
      body: new Uint8Array(raw),
    }).formData();
  } catch {
    return voltar(false, "Não consegui ler o formulário.");
  }
  // Double-submit: o token do formulário tem de bater com o da sessão.
  if (String(form.get("csrf") ?? "") !== sessao.csrf) {
    return NextResponse.json({ ok: false, motivo: "csrf" }, { status: 403 });
  }

  const acao = String(form.get("acao") ?? "");
  let r: ResultadoAcao;
  switch (acao) {
    case "bio":
      r = await salvarBio(sessao.professionalId, String(form.get("bio") ?? ""));
      break;
    case "servicos":
      r = await salvarServicos(sessao.professionalId, form.getAll("servicos").map((v) => String(v)));
      break;
    case "disponibilidade":
      r = await salvarDisponibilidade(sessao.professionalId, String(form.get("data") ?? ""), String(form.get("dias") ?? ""));
      break;
    case "publicar":
      r = await definirPublicacao(sessao.professionalId, true);
      break;
    case "despublicar":
      r = await definirPublicacao(sessao.professionalId, false);
      break;
    case "remover-foto":
      if (!portfolioHabilitado()) { r = { ok: false, mensagem: "Fotos indisponíveis no momento." }; break; }
      r = await removerFotoDoPerfil(sessao.professionalId, String(form.get("codigo") ?? ""));
      break;
    case "foto": {
      if (!portfolioHabilitado()) { r = { ok: false, mensagem: "Fotos indisponíveis no momento." }; break; }
      const file = form.get("foto");
      if (!(file instanceof Blob) || file.size === 0) { r = { ok: false, mensagem: "Escolha uma imagem para enviar." }; break; }
      if (file.size > MAX_UPLOAD_BYTES) { r = { ok: false, mensagem: "A imagem passou de 6 MB. Envie uma versão menor." }; break; }
      const licenca = ["on", "true", "1", "sim"].includes(String(form.get("licenca") ?? "").toLowerCase());
      const bytes = Buffer.from(await file.arrayBuffer());
      r = await adicionarFotoUpload(sessao.professionalId, bytes, licenca);
      break;
    }
    default:
      r = { ok: false, mensagem: "Ação não reconhecida." };
  }
  return voltar(r.ok, r.mensagem);
}
