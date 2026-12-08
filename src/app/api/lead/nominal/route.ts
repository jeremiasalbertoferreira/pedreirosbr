import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../lib/db";
import { getCidade } from "../../../../lib/data/cidades";
import { corpoPublico, limitar, limitarPorIp, normalizarWhatsApp, consentVersionsClienteAceitas } from "../../../../lib/public-request";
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
 * Pedido de orçamento NOMINAL (fase 8): "Pedir orçamento a [Nome]" no perfil público. Cria um pedido que
 * vai PRIMEIRO ao profissional do perfil (preferredProfessionalId), no mesmo medidor de cobrança e com a
 * mesma trava de repasse. O cliente aceita o consentimento v2 (versão nominal) e confirma pelo WhatsApp
 * como hoje. Só com perfil público LIGADO e perfil publicado/ativo. Nunca entrega a outro sem o SIM do cliente.
 */
export async function POST(req: NextRequest) {
  try {
    if (!perfilPublicoHabilitado()) return NextResponse.json({ ok: false, error: "Indisponível." }, { status: 404 });
    const body = await corpoPublico(req);
    const whatsapp = normalizarWhatsApp(body.whatsapp);
    const slug = typeof body.slug === "string" ? body.slug : "";
    const autoriza = body.quoteConsent === true;
    const versaoAceita = typeof body.consentVersion === "string" && consentVersionsClienteAceitas().includes(body.consentVersion);
    // O pedido nominal só existe para mandar o contato ao profissional: exige o aceite afirmativo e a versão v2.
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
    const summary = `Pedido de orçamento para ${primeiroNome} em ${cidade.nome}/${cidade.uf}` + (descricaoCliente ? `: ${descricaoCliente}` : "");
    const lead = await prisma.lead.create({ data: {
      servico: "orcamento", territorySlug: prof.territorySlug, whatsapp, origem: "perfil_nominal",
      descricao: summary,
      consentAt: new Date(), consentVersion: body.consentVersion,
      preferredProfessionalId: prof.id,
      resultado: { summary, materials: "" },
    } });
    await registrarEventoNegocio({ tipo: "pedido_nominal", territorySlug: lead.territorySlug, leadId: lead.id, professionalId: prof.id, dados: { origem: "perfil_nominal" } });
    const verificationUrl = await criarVerificacao("LEAD", whatsapp,
      { leadId: lead.id, summary, materials: "", city: cidade.nome, uf: cidade.uf }, { autorizaContato: true });
    return NextResponse.json({ ok: true, verificationUrl });
  } catch {
    return NextResponse.json({ ok: false, error: "Não foi possível preparar seu pedido." }, { status: 400 });
  }
}
