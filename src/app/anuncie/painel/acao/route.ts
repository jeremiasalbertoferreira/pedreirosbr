import { NextRequest, NextResponse } from "next/server";
import { SITE_URL } from "../../../../oficios";
import { sessaoAnunciante, COOKIE_SESSAO } from "../../../../lib/anuncios/sessao";
import { criarRecarga } from "../../../../lib/anuncios/recarga";
import { criarCriativo } from "../../../../lib/anuncios/criativos";
import { criarCampanha, ativarCampanha, pausarCampanha, encerrarCampanha, type TipoCampanha } from "../../../../lib/anuncios/campanhas";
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

const voltar = (msg: string) => NextResponse.redirect(`${SITE_URL}/anuncie/painel?msg=${encodeURIComponent(msg)}`, 303);

export async function POST(req: NextRequest) {
  if (!origemValida(req)) return NextResponse.json({ ok: false, motivo: "origem" }, { status: 403 });
  const sessao = await sessaoAnunciante(req.cookies.get(COOKIE_SESSAO)?.value);
  if (!sessao) return NextResponse.json({ ok: false, motivo: "sessao" }, { status: 403 });
  let form: FormData;
  try { form = await req.formData(); } catch { return voltar("Não foi possível processar o formulário."); }
  if (String(form.get("csrf") ?? "") !== sessao.csrf) return NextResponse.json({ ok: false, motivo: "csrf" }, { status: 403 });
  const acao = String(form.get("acao") ?? "");
  const id = sessao.anuncianteId;
  const g = (k: string) => String(form.get(k) ?? "");
  const lista = (k: string) => g(k).split(",").map((s) => s.trim()).filter(Boolean);

  if (acao === "recarga") {
    const reais = Number(g("valorReais"));
    const centavos = Number.isFinite(reais) ? Math.round(reais * 100) : NaN;
    const r = await criarRecarga(id, centavos);
    if (r.ok && r.link) {
      return paginaHtml("Recarga por Pix", `<h1>Recarga por Pix</h1>`
        + `<p>Pague o Pix para creditar o saldo. O crédito entra após a confirmação do pagamento.</p>`
        + `<p><a href="${esc(r.link)}"><button type="button" ${BOTAO}>Pagar no Asaas</button></a></p>`
        + `<p><a href="${SITE_URL}/anuncie/painel">Voltar ao painel</a></p>`);
    }
    return voltar(r.erro === "valor_fora_da_faixa" ? "Valor fora da faixa permitida." : r.erro === "cobranca_desabilitada" ? "Recargas indisponíveis no momento." : "Não foi possível criar a recarga agora.");
  }

  if (acao === "criar-criativo") {
    let logo: Buffer | null = null;
    const arquivo = form.get("logo");
    if (arquivo instanceof File && arquivo.size > 0) logo = Buffer.from(await arquivo.arrayBuffer());
    const r = await criarCriativo(id, { titulo: g("titulo"), texto: g("texto"), chamada: g("chamada"), destinoTipo: g("destinoTipo"), destinoUrl: g("destinoUrl"), logo });
    if (!r.ok) return voltar(r.erro === "logo_invalido" ? "Logo inválido (PNG/JPG/WebP até 300 KB)." : "Não foi possível criar o criativo.");
    return voltar(r.status === "APROVADO" ? "Criativo aprovado." : r.status === "EM_ANALISE" ? "Criativo enviado para conferência." : `Criativo reprovado: ${r.motivo ?? ""}`);
  }

  if (acao === "criar-campanha") {
    const tipo = g("tipo") as TipoCampanha;
    const r = await criarCampanha(id, {
      criativoId: g("criativoId"), nome: g("nome"), tipo, posicoes: lista("posicoes"),
      geoTipo: tipo === "PATROCINIO_LOCAL" ? "CIDADE" : tipo === "CPC" ? (g("cidadeSlug") ? "CIDADE" : "BRASIL") : "BRASIL",
      cidadeSlug: g("cidadeSlug") || null, servicos: lista("servicos"),
      lanceCentavos: g("lanceCentavos") ? Number(g("lanceCentavos")) : null,
      orcamentoDiarioCentavos: g("orcamentoDiarioCentavos") ? Number(g("orcamentoDiarioCentavos")) : null,
    });
    return voltar(r.ok ? "Campanha criada (rascunho). Ative para começar." : `Não foi possível criar a campanha (${r.erro}).`);
  }

  if (acao === "ativar") {
    const r = await ativarCampanha(id, g("campanhaId"));
    return voltar(r.ok ? "Campanha ativada." : r.erro === "sem_saldo" ? "Sem saldo para ativar o patrocínio." : r.erro === "cidade_cheia" ? "A cidade já está com o número máximo de patrocinadores." : r.erro === "categoria_ocupada" ? "Esta categoria já tem patrocinador." : `Não foi possível ativar (${r.erro}).`);
  }
  if (acao === "pausar") { const r = await pausarCampanha(id, g("campanhaId")); return voltar(r.ok ? "Campanha pausada." : "Não foi possível pausar."); }
  if (acao === "encerrar") { const r = await encerrarCampanha(id, g("campanhaId")); return voltar(r.ok ? "Campanha encerrada (o mês corrente não é devolvido)." : "Não foi possível encerrar."); }

  return voltar("Ação desconhecida.");
}
