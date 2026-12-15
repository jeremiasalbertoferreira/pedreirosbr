import { NextRequest, NextResponse } from "next/server";
import { SITE_URL } from "../../../../oficios";
import { prisma } from "../../../../lib/db";
import { sessaoAnunciante, COOKIE_SESSAO } from "../../../../lib/anuncios/sessao";
import { criarRecarga } from "../../../../lib/anuncios/recarga";
import { criarCriativo, editarCriativo } from "../../../../lib/anuncios/criativos";
import { criarCampanha, ativarCampanha, pausarCampanha, encerrarCampanha, editarCampanhaCpc, estimativaExibicoes, type TipoCampanha } from "../../../../lib/anuncios/campanhas";
import { paginaHtml, esc, BOTAO } from "../../../../lib/anuncios/html";
import { adsHabilitado } from "../../../../lib/anuncios/config";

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

  // Vitrine desligada: nenhum gasto/criação novos (as já emitidas conciliam normalmente). Pausar/encerrar seguem.
  if (!adsHabilitado() && ["recarga", "criar-criativo", "editar-criativo", "criar-campanha", "ativar", "ativar-confirmar"].includes(acao)) {
    return voltar("A vitrine de anúncios está em breve. Nenhuma ação foi realizada.");
  }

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

  if (acao === "criar-criativo" || acao === "editar-criativo") {
    let logo: Buffer | null = null;
    const arquivo = form.get("logo");
    if (arquivo instanceof File && arquivo.size > 0) logo = Buffer.from(await arquivo.arrayBuffer());
    const entrada = { titulo: g("titulo"), texto: g("texto"), chamada: g("chamada"), destinoTipo: g("destinoTipo"), destinoUrl: g("destinoUrl"), logo };
    const r = acao === "editar-criativo" ? await editarCriativo(id, g("criativoId"), entrada) : await criarCriativo(id, entrada);
    if (!r.ok) return voltar(r.erro === "logo_invalido" ? "Logo inválido (PNG/JPG/WebP até 300 KB)." : r.erro === "criativo_invalido" ? "Criativo não encontrado." : "Não foi possível salvar o criativo.");
    return voltar(r.status === "APROVADO" ? "Criativo aprovado." : r.status === "EM_ANALISE" ? "Criativo enviado para conferência." : `Criativo reprovado: ${r.motivo ?? ""}`);
  }

  if (acao === "criar-campanha") {
    const tipo = g("tipo") as TipoCampanha;
    const geoTipo = tipo === "PATROCINIO_LOCAL" ? "CIDADE"
      : tipo === "PATROCINIO_CATEGORIA" ? "BRASIL"
      : (g("geoTipo") || (g("cidadeSlug") ? "CIDADE" : "BRASIL"));
    const r = await criarCampanha(id, {
      criativoId: g("criativoId"), nome: g("nome"), tipo, posicoes: lista("posicoes"),
      geoTipo, uf: g("uf") || null, cidadeSlug: g("cidadeSlug") || null, servicos: lista("servicos"),
      portes: lista("portes"), raioKm: g("raioKm") ? Number(g("raioKm")) : null,
      lanceCentavos: g("lanceCentavos") ? Number(g("lanceCentavos")) : null,
      orcamentoDiarioCentavos: g("orcamentoDiarioCentavos") ? Number(g("orcamentoDiarioCentavos")) : null,
    });
    return voltar(r.ok ? "Campanha criada (rascunho). Ative para começar." : `Não foi possível criar a campanha (${r.erro}).`);
  }

  // Ativar patrocínio: mostra preço, período e estimativa ANTES de confirmar (debita o mês na confirmação).
  if (acao === "ativar") {
    const camp = await prisma.anuncioCampanha.findFirst({ where: { id: g("campanhaId"), anuncianteId: id } });
    if (!camp) return voltar("Campanha não encontrada.");
    if (camp.tipo === "CPC") { const r = await ativarCampanha(id, camp.id); return voltar(resultadoAtivacao(r)); }
    const est = await estimativaExibicoes({ posicao: camp.posicoes[0], cidadeSlug: camp.cidadeSlug, servico: camp.servicos[0] });
    const fim = new Date(Date.now() + 30 * 86400000).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
    return paginaHtml("Confirmar ativação", `<h1>Confirmar ativação do patrocínio</h1>`
      + `<p><strong>${esc(camp.nome)}</strong> — ${esc(camp.tipo)}</p>`
      + `<p>Preço do mês: <strong>${esc(((camp.precoMensalCentavos ?? 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }))}</strong> (debitado do saldo agora).</p>`
      + `<p>Período: 30 dias, até ${esc(fim)}. Renovação automática pelo saldo. Encerrar não devolve o mês corrente.</p>`
      + `<p>Estimativa: ${esc(est.texto)}.</p>`
      + `<form method="post" action="${SITE_URL}/anuncie/painel/acao">`
      + `<input type="hidden" name="csrf" value="${esc(sessao.csrf)}"><input type="hidden" name="acao" value="ativar-confirmar"><input type="hidden" name="campanhaId" value="${esc(camp.id)}">`
      + `<button type="submit" ${BOTAO}>Confirmar e debitar o mês</button></form>`
      + `<p><a href="${SITE_URL}/anuncie/painel">Cancelar</a></p>`);
  }
  if (acao === "editar-campanha") {
    const r = await editarCampanhaCpc(id, g("campanhaId"), {
      lanceCentavos: g("lanceCentavos") ? Number(g("lanceCentavos")) : null,
      orcamentoDiarioCentavos: g("orcamentoDiarioCentavos") ? Number(g("orcamentoDiarioCentavos")) : null,
      posicoes: g("posicoes") ? lista("posicoes") : undefined,
      servicos: g("servicos") ? lista("servicos") : undefined,
      portes: g("portes") ? lista("portes") : undefined,
      geoTipo: g("geoTipo") || undefined, uf: g("uf") || null, cidadeSlug: g("cidadeSlug") || null,
      raioKm: g("raioKm") ? Number(g("raioKm")) : null,
    });
    return voltar(r.ok ? "Campanha atualizada." : `Não foi possível editar (${r.erro}).`);
  }
  if (acao === "ativar-confirmar") { const r = await ativarCampanha(id, g("campanhaId")); return voltar(resultadoAtivacao(r)); }
  if (acao === "pausar") { const r = await pausarCampanha(id, g("campanhaId")); return voltar(r.ok ? "Campanha pausada." : "Não foi possível pausar."); }
  if (acao === "encerrar") { const r = await encerrarCampanha(id, g("campanhaId")); return voltar(r.ok ? "Campanha encerrada (o mês corrente não é devolvido)." : "Não foi possível encerrar."); }

  return voltar("Ação desconhecida.");
}

function resultadoAtivacao(r: { ok: boolean; erro?: string }): string {
  if (r.ok) return "Campanha ativada.";
  if (r.erro === "sem_saldo") return "Sem saldo para ativar o patrocínio.";
  if (r.erro === "cidade_cheia") return "A cidade já está com o número máximo de patrocinadores.";
  if (r.erro === "categoria_ocupada") return "Esta categoria já tem patrocinador.";
  return `Não foi possível ativar (${r.erro}).`;
}
