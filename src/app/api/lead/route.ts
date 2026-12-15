import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../lib/db";
import { getCidade } from "../../../lib/data/cidades";
import { UFS, type UFData } from "../../../lib/data/ufs";
import { getOficioAtivo } from "../../../oficios";
import { corpoPublico, limitar, limitarPorIp, normalizarWhatsApp, consentVersionsClienteAceitas } from "../../../lib/public-request";
import { criarVerificacao } from "../../../lib/verification";
import { calcularServico, materiaisDoResultado, resumoDoResultado, valoresDoPedido } from "../../../lib/calc/servico";
import { registrarEventoNegocio } from "../../../lib/metricas/eventos";
import { getQuantidade, validar, type ValoresQ } from "../../../lib/quantidades";
import { raioRoteamentoKm } from "../../../lib/roteamento";
import { oficioDoServico } from "../../../oficios/especialidades";
import { materiaisDaQuantidade, materiaisDoServico } from "../../../lib/monetizacao/materiais";
import type { MaterialBusca } from "../../../lib/monetizacao/afiliados";
import { gerarListaToken, listaComprasClienteAtiva } from "../../../lib/lista-compras";

/** Origens aceitas da calculadora. "calculadora_cta" = veio do botão "Pedir orçamento…" (fase 7). */
const ORIGENS_LEAD = new Set(["calculadora", "calculadora_cta"]);

/** Monta o resumo/serviço do pedido, recalculando NO SERVIDOR a partir das medidas recebidas. Devolve null
 *  se a calculadora/medidas forem inválidas. Dois tipos: serviço (preço) e quantidade (geometria). */
function montarPedido(body: Record<string, unknown>, local: string, uf: UFData):
  { servicoSlug: string; summary: string; materials: string; valorMaxCentavos?: number; areaM2?: number; materiaisLista: MaterialBusca[] } | null {
  if (body.tipoCalc === "quantidade") {
    const q = typeof body.quantidadeSlug === "string" ? getQuantidade(body.quantidadeSlug) : undefined;
    if (!q) return null;
    const valores = (body.valores && typeof body.valores === "object" && !Array.isArray(body.valores)) ? (body.valores as ValoresQ) : {};
    if (validar(q, valores)) return null; // medidas fora da faixa → recusa (mesma validação da página)
    const r = q.calcular(valores);
    // Calculadora de quantidade (geometria) não estima preço; guarda a área quando houver, como sinal de porte.
    const area = Number((valores as Record<string, unknown>).area);
    return { servicoSlug: q.slug, summary: `${q.nome} em ${local}: ${r.principal.rotulo} — ${r.principal.valor}`, materials: r.lista.join("; "),
      // Lista de materiais do pedido (fase 18): sempre montada NO SERVIDOR pela mesma função da calculadora.
      materiaisLista: materiaisDaQuantidade(q.slug, valores, r),
      ...(Number.isFinite(area) && area > 0 ? { areaM2: area } : {}) };
  }
  const service = getOficioAtivo().servicos.find((s) => s.slug === body.servico);
  if (!service) return null;
  const valores = valoresDoPedido(service, body.valores);
  const resultado = valores ? calcularServico(service, valores, uf) : null;
  return {
    servicoSlug: service.slug,
    summary: resultado ? resumoDoResultado(service, local, resultado) : `${service.nome} em ${local}`,
    materials: resultado ? materiaisDoResultado(resultado) : "",
    // Lista de materiais do pedido (fase 18): do próprio resultado; vazio quando não há cálculo (pedido nominal).
    materiaisLista: resultado ? materiaisDoServico(resultado) : [],
    // Sinal numérico de PORTE (fase 12): valor estimado (teto da faixa) e área efetiva, calculados no
    // servidor. Alimentam o experimento preco_por_porte (porteDoPedido). Só numéricos; nunca texto livre.
    ...(resultado ? { valorMaxCentavos: Math.round(resultado.totalMax * 100), areaM2: resultado.areaEfetiva } : {}),
  };
}

export async function POST(req: NextRequest) {
  try {
    const body = await corpoPublico(req);
    const whatsapp = normalizarWhatsApp(body.whatsapp);
    const city = typeof body.territorySlug === "string" ? getCidade(body.territorySlug) : undefined;
    const uf = UFS.find(u => u.uf === body.uf);
    // Aceita a v2 (nova) e a versão legada só dentro do período de transição (não invalida pedidos já criados).
    const versaoAceita = typeof body.consentVersion === "string" &&
      consentVersionsClienteAceitas().includes(body.consentVersion);
    const autoriza = body.quoteConsent === true;
    const origem = ORIGENS_LEAD.has(body.origem) ? body.origem : "calculadora";
    // CTA (fase 7): "Pedir orçamento a um pedreiro" SÓ vale com aceite v2 afirmativo E cidade conhecida.
    // Sem isso não é um pedido pelo CTA — recusa (o cliente pode usar o fluxo normal/cópia).
    const ctaValido = origem !== "calculadora_cta" || (autoriza && !!city);
    if (!whatsapp || !uf || (!city && body.territorySlug !== `uf-${uf.uf.toLowerCase()}`) ||
        (city && city.uf !== uf.uf) || (autoriza && !city) || !versaoAceita || !ctaValido) {
      return NextResponse.json({ ok: false, error: "Confira o telefone e a região. Para pedir orçamento, selecione uma cidade e marque a autorização." }, { status: 400 });
    }
    const local = city?.nome ?? uf.nome;
    // O texto que sai pelo número oficial é montado aqui, refazendo o cálculo com as medidas recebidas.
    // Nada do que o navegador escreve como texto livre é repetido na mensagem.
    const pedido = montarPedido(body, local, uf);
    if (!pedido) {
      return NextResponse.json({ ok: false, error: "Confira a calculadora e as medidas." }, { status: 400 });
    }
    if (!await limitarPorIp(req, "lead", 20) || !await limitar(`lead:${whatsapp}`)) return NextResponse.json({ ok: false, error: "Muitas tentativas. Aguarde uma hora." }, { status: 429 });
    const { servicoSlug, summary, materials, valorMaxCentavos, areaM2, materiaisLista } = pedido;
    // Lista de materiais do pedido (fase 18): só com cálculo, lista não vazia e o kill switch ligado.
    // O token é aleatório (256 bits), nunca o id interno; é a chave da página pública /lista/[codigo].
    const temLista = materiaisLista.length > 0 && listaComprasClienteAtiva();
    const listaToken = temLista ? gerarListaToken() : null;
    const lead = await prisma.lead.create({ data: {
      servico: servicoSlug, territorySlug: city?.slug ?? `uf-${uf.uf.toLowerCase()}`, whatsapp, origem,
      descricao: autoriza ? summary : null,
      ...(listaToken ? { listaToken } : {}),
      // Ofício do pedido derivado do serviço (fase 9), quando há correspondência confiável; senão null.
      oficio: oficioDoServico(servicoSlug),
      // Alcance autorizado (fase 9): congela o raio vigente, coerente com o texto de consentimento lido
      // ("sua cidade ou uma cidade próxima"). Só faz sentido com cidade conhecida (UF não tem sede/raio).
      alcanceKm: city ? raioRoteamentoKm() : 0,
      // Guarda a versão aceita pelo cliente (v2 nova ou legada no período de transição), nunca uma fixa.
      consentAt: autoriza ? new Date() : null, consentVersion: body.consentVersion,
      resultado: { summary, materials, ...(valorMaxCentavos !== undefined ? { valorMaxCentavos } : {}), ...(areaM2 !== undefined ? { areaM2 } : {}),
        // Lista estruturada (fase 18), fonte da página /lista e dos blocos: rótulo, termo, quantidade (texto), curto.
        ...(temLista ? { materiaisLista } : {}) },
    } });
    // Funil (fase 7): pedido criado. Sem PII — só serviço, origem e se já tem cidade. Nunca bloqueia o fluxo.
    await registrarEventoNegocio({ tipo: "pedido_criado", territorySlug: lead.territorySlug, leadId: lead.id,
      dados: { servico: servicoSlug, origem, comCidade: !!city } });
    const verificationUrl = await criarVerificacao("LEAD", whatsapp,
      { leadId: lead.id, summary, materials, city: local, uf: uf.uf }, { autorizaContato: autoriza });
    // Lista de materiais (fase 18): devolvida ao navegador só para o bloco discreto da confirmação (código +
    // itens já montados no servidor). Nunca aceitamos lista vinda do cliente; esta é a mesma gravada no pedido.
    return NextResponse.json({ ok: true, verificationUrl, whatsappEnviado: false,
      ...(listaToken ? { lista: { codigo: listaToken, materiais: materiaisLista } } : {}) });
  } catch {
    return NextResponse.json({ ok: false, error: "Não foi possível preparar sua solicitação." }, { status: 400 });
  }
}
