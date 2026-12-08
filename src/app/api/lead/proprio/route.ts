import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../lib/db";
import { getCidade } from "../../../../lib/data/cidades";
import { corpoPublico, limitar, limitarPorIp, normalizarWhatsApp, CONSENT_VERSION_CLIENTE } from "../../../../lib/public-request";
import { perfilPublicoHabilitado } from "../../../../lib/perfil-publico/config";
import { FILTRO_PERFIL_PUBLICO } from "../../../../lib/perfil-publico/dados";
import { criarVerificacao } from "../../../../lib/verification";
import { registrarEventoNegocio } from "../../../../lib/metricas/eventos";

export const runtime = "nodejs";

const CONTROLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮]/g;

/** Texto curto que o cliente escreve descrevendo a obra. Sem controle; só o que couber em 200 caracteres. */
function limparDescricao(valor: unknown): string {
  if (typeof valor !== "string") return "";
  return valor.replace(CONTROLE, "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/**
 * Pedido de orçamento pelo LINK PESSOAL do pedreiro (fase 10): /ir/[slug]. Diferente do nominal comum, este
 * é um "contato trazido pelo próprio profissional": vai SÓ a ele, de graça (tipo PROPRIO em LeadDelivery:
 * nunca cobra, não consome os clientes grátis). O marcador é origem="link_pedreiro" — gravado AQUI, no
 * servidor. É a ÚNICA porta que cria esse tipo: a API comum (/api/lead) e a nominal (/api/lead/nominal)
 * fixam a própria origem e nunca produzem PROPRIO. Se o dono do link não puder receber, o cliente é
 * perguntado e só vai a outro com o SIM (mesmo fallback do nominal). Limite por IP/telefone como sempre.
 */
export async function POST(req: NextRequest) {
  try {
    if (!perfilPublicoHabilitado()) return NextResponse.json({ ok: false, error: "Indisponível." }, { status: 404 });
    const body = await corpoPublico(req);
    const whatsapp = normalizarWhatsApp(body.whatsapp);
    const slug = typeof body.slug === "string" ? body.slug : "";
    const autoriza = body.quoteConsent === true;
    // Fluxo NOVO: exige a v2 do consentimento (não aceita a versão legada de transição).
    const versaoAceita = body.consentVersion === CONSENT_VERSION_CLIENTE;
    if (!whatsapp || !slug || !autoriza || !versaoAceita) {
      return NextResponse.json({ ok: false, error: "Confira o telefone e marque a autorização para pedir o orçamento." }, { status: 400 });
    }
    const prof = await prisma.professional.findFirst({
      where: { ...FILTRO_PERFIL_PUBLICO, slug },
      select: { id: true, nome: true, territorySlug: true },
    });
    if (!prof) return NextResponse.json({ ok: false, error: "Perfil não encontrado." }, { status: 404 });
    const cidade = getCidade(prof.territorySlug);
    if (!cidade) return NextResponse.json({ ok: false, error: "Perfil indisponível." }, { status: 400 });
    if (!await limitarPorIp(req, "lead", 20) || !await limitar(`lead:${whatsapp}`)) {
      return NextResponse.json({ ok: false, error: "Muitas tentativas. Aguarde uma hora." }, { status: 429 });
    }
    const primeiroNome = prof.nome.trim().split(/\s+/)[0];
    const descricaoCliente = limparDescricao(body.descricao);
    // Resumo ESTRUTURADO (serviço + região). O texto livre do cliente fica só em Lead.descricao (que a
    // retenção LGPD apaga e que nunca é encaminhado antes do contato), nunca no resumo do pedido.
    const summary = `Pedido de orçamento para ${primeiroNome} em ${cidade.nome}/${cidade.uf}`;
    const lead = await prisma.lead.create({ data: {
      servico: "orcamento", territorySlug: prof.territorySlug, whatsapp, origem: "link_pedreiro",
      descricao: descricaoCliente ? `${summary} — nota do cliente: ${descricaoCliente}` : summary,
      consentAt: new Date(), consentVersion: body.consentVersion,
      preferredProfessionalId: prof.id,
      // Guarda o slug validado do link no snapshot do pedido (atribuição completa da origem link_pedreiro).
      resultado: { summary, materials: "", slug },
    } });
    // Funil (fase 7/10): pedido_criado com origem link_pedreiro — o painel distingue os contatos que o
    // próprio profissional trouxe. Sem PII; nunca bloqueia o fluxo.
    await registrarEventoNegocio({ tipo: "pedido_criado", territorySlug: lead.territorySlug, leadId: lead.id, dados: { servico: "orcamento", origem: "link_pedreiro", comCidade: true } });
    const verificationUrl = await criarVerificacao("LEAD", whatsapp,
      { leadId: lead.id, summary, materials: "", city: cidade.nome, uf: cidade.uf }, { autorizaContato: true });
    return NextResponse.json({ ok: true, verificationUrl });
  } catch {
    return NextResponse.json({ ok: false, error: "Não foi possível preparar seu pedido." }, { status: 400 });
  }
}
