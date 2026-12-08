import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../lib/db";
import { getCidade } from "../../../lib/data/cidades";
import { UFS } from "../../../lib/data/ufs";
import { getOficioAtivo } from "../../../oficios";
import { corpoPublico, limitar, limitarPorIp, normalizarWhatsApp, CONSENT_VERSIONS_CLIENTE_ACEITAS } from "../../../lib/public-request";
import { criarVerificacao } from "../../../lib/verification";
import { calcularServico, materiaisDoResultado, resumoDoResultado, valoresDoPedido } from "../../../lib/calc/servico";

export async function POST(req: NextRequest) {
  try {
    const body = await corpoPublico(req);
    const whatsapp = normalizarWhatsApp(body.whatsapp);
    const city = typeof body.territorySlug === "string" ? getCidade(body.territorySlug) : undefined;
    const uf = UFS.find(u => u.uf === body.uf);
    const service = getOficioAtivo().servicos.find(s => s.slug === body.servico);
    // Aceita a v2 (nova) e a versão legada durante o período de transição (não invalida pedidos já criados).
    const versaoAceita = typeof body.consentVersion === "string" &&
      (CONSENT_VERSIONS_CLIENTE_ACEITAS as readonly string[]).includes(body.consentVersion);
    if (!whatsapp || !uf || !service || (!city && body.territorySlug !== `uf-${uf.uf.toLowerCase()}`) ||
        (city && city.uf !== uf.uf) || (body.quoteConsent === true && !city) || !versaoAceita) {
      return NextResponse.json({ ok: false, error: "Confira o telefone e a região. Para pedir orçamento, selecione uma cidade." }, { status: 400 });
    }
    if (!await limitarPorIp(req, "lead", 20) || !await limitar(`lead:${whatsapp}`)) return NextResponse.json({ ok: false, error: "Muitas tentativas. Aguarde uma hora." }, { status: 429 });
    // O texto que sai pelo número oficial é montado aqui, refazendo o cálculo com as
    // medidas recebidas. Nada do que o navegador escreve como texto livre é repetido
    // na mensagem: quem preenche o formulário não controla o que o destinatário lê.
    const local = city?.nome ?? uf.nome;
    const valores = valoresDoPedido(service, body.valores);
    const resultado = valores ? calcularServico(service, valores, uf) : null;
    const summary = resultado ? resumoDoResultado(service, local, resultado) : `${service.nome} em ${local}`;
    const materials = resultado ? materiaisDoResultado(resultado) : "";
    const autoriza = body.quoteConsent === true;
    const lead = await prisma.lead.create({ data: {
      servico: service.slug, territorySlug: city?.slug ?? `uf-${uf.uf.toLowerCase()}`, whatsapp, origem: "calculadora",
      descricao: autoriza ? summary : null,
      // Guarda a versão aceita pelo cliente (v2 nova ou legada no período de transição), nunca uma fixa.
      consentAt: autoriza ? new Date() : null, consentVersion: body.consentVersion,
      resultado: { summary, materials },
    } });
    const verificationUrl = await criarVerificacao("LEAD", whatsapp,
      { leadId: lead.id, summary, materials, city: local, uf: uf.uf }, { autorizaContato: autoriza });
    return NextResponse.json({ ok: true, verificationUrl, whatsappEnviado: false });
  } catch {
    return NextResponse.json({ ok: false, error: "Não foi possível preparar sua solicitação." }, { status: 400 });
  }
}
