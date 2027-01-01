import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../lib/db";
import { lerEstadoSonda, lerEstadoToken, situacaoPublicaWhatsapp } from "../../../../lib/metricas/whatsapp-sonda";
import { alertaExternoConfigurado, enviarAlertaExterno } from "../../../../lib/alerta-externo";
import { resumoAtivacaoAds } from "../../../../lib/anuncios/ativacao";
import { segredoIgual } from "../../../../lib/webhook-security";
import { contarPedidosAguardando, inicioDaJanelaDeEntrega } from "../../../../lib/pedidos";
import { avaliarDemandaCidade, cidadesLiberadasPorVariavel, demandaJanelaDias, demandaMinimaPedidos } from "../../../../lib/demanda";
import { definirDisjuntor, estadoDisjuntor } from "../../../../lib/disjuntor";
import { normalizarWhatsApp } from "../../../../lib/public-request";
import { ajusteOperador } from "../../../../lib/creditos";
import { EXPERIMENTOS, estadoExperimento } from "../../../../lib/experimentos";
import { definirNoindexForcado, estadoNoindexForcado } from "../../../../lib/seo/indexacao";

/** Diagnóstico somente leitura. Nunca retorna CPF, telefone, conteúdo ou segredos. */
export async function GET(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  if (!segredoIgual(req.headers.get("authorization"), process.env.INTERNAL_JOB_TOKEN ? `Bearer ${process.env.INTERNAL_JOB_TOKEN}` : undefined)) {
    return NextResponse.json({ ok: false }, { status: 403, headers });
  }
  try {
    const stale = new Date(Date.now() - 15 * 60000);
    const [outbox, billing, receipts, entregas] = await Promise.all([
      prisma.outboundMessage.findMany({ where: { OR: [{ state: "REVIEW" }, { state: "SENDING", updatedAt: { lt: stale } }] },
        select: { key: true, kind: true, state: true, attempts: true, updatedAt: true }, take: 50, orderBy: { updatedAt: "asc" } }),
      prisma.billingSubscription.findMany({ where: { OR: [{ state: "REVIEW" }, { state: "CREATING", updatedAt: { lt: stale } }, { state: "EMITINDO", updatedAt: { lt: stale } },
        { cancellationState: "REVIEW" }, { cancellationState: { in: ["PROCESSING", "SUBMITTED"] }, updatedAt: { lt: stale } },
        { overdueSince: { not: null } },
        // Titular pediu cancelamento enquanto a emissão estava em conferência: concluir à mão.
        { cancellationRequestedAt: { not: null }, cancellationState: null, state: { not: "CANCELLED" } },
        // Vaga reservada há mais de 5 dias sem nenhuma fatura registrada: conferir no Asaas.
        { state: "READY", activePaymentId: null, latestPaymentId: null, createdAt: { lt: new Date(Date.now() - 5 * 86400000) } }] },
        select: { professionalId: true, subscriptionId: true, state: true, cancellationState: true, cancellationRequestedAt: true, overdueSince: true, updatedAt: true },
        take: 50, orderBy: { updatedAt: "asc" } }),
      prisma.webhookReceipt.findMany({ where: { OR: [{ state: "FAILED" }, { state: "PROCESSING", updatedAt: { lt: stale } }] },
        select: { provider: true, eventId: true, state: true, updatedAt: true }, take: 50, orderBy: { updatedAt: "asc" } }),
      // Cobrança avulsa (contato de cliente) que recebeu pagamento mas não pôde entregar: estorno manual.
      prisma.leadDelivery.findMany({ where: { tipo: "PAGO", cobrancaEstado: "REVIEW" },
        select: { id: true, estado: true, cobrancaEstado: true, updatedAt: true }, take: 50, orderBy: { updatedAt: "asc" } }),
    ]);
    // Notas fiscais aguardando configuração/emissão ou com erro. Sem telefone/CPF (a tabela não os guarda).
    const notasPendentes = await prisma.notaFiscal.findMany({ where: { estado: { in: ["PENDENTE_CONFIG", "PENDENTE", "ERRO"] } },
      select: { id: true, origem: true, estado: true, valorCentavos: true, erro: true, createdAt: true }, take: 50, orderBy: { createdAt: "asc" } });
    const disjuntor = await estadoDisjuntor(prisma);
    // Disjuntor SEO (fase 13): cidades em noindex forçado pelo operador.
    const noindexForcado = await estadoNoindexForcado(prisma).catch(() => []);
    // Experimentos (fase 12): estado on/off e holdout de cada experimento registrado. Padrão desligado.
    const experimentos = await Promise.all(Object.values(EXPERIMENTOS).map(async def => {
      const e = await estadoExperimento(prisma, def.chave);
      return { chave: def.chave, descricao: def.descricao, implementado: def.implementado, ligado: e.ligado, percentualHoldout: e.percentualHoldout };
    }));
    // Pedidos autorizados esperando profissional, por cidade, e o tamanho da fila de cada uma.
    // Só contagens: nenhum telefone, nome ou conteúdo. O número vem da mesma função das
    // mensagens (contarPedidosAguardando, por pessoa): pedido repetido não infla.
    const aguardando = await prisma.lead.groupBy({ by: ["territorySlug"], where: {
      verifiedAt: { not: null }, consentAt: { not: null }, deliveryState: "WAITING_PROFESSIONAL", createdAt: { gte: inicioDaJanelaDeEntrega() },
    } });
    const pedidosAguardando = await Promise.all(aguardando.map(async g => ({
      cidade: g.territorySlug, pedidos: await contarPedidosAguardando(prisma, g.territorySlug),
      naFila: await prisma.professional.count({ where: { territorySlug: g.territorySlug, verifiedAt: { not: null }, status: "capturado" } }),
      convidados: await prisma.professional.count({ where: { territorySlug: g.territorySlug, status: { in: ["contatado", "interessado"] } } }),
      assinante: await prisma.professional.count({ where: { territorySlug: g.territorySlug, status: "assinante" } }) > 0,
    })));
    // Portão de demanda por cidade com pedido recente ou fila. Só contagens válidas
    // (pessoas distintas, verificadas, que pediram profissional); quem só pediu cópia vem à parte.
    const janelaDias = demandaJanelaDias();
    const [comPedido, comFila] = await Promise.all([
      prisma.lead.groupBy({ by: ["territorySlug"], where: { verifiedAt: { not: null }, createdAt: { gte: new Date(Date.now() - janelaDias * 86400000) } } }),
      prisma.professional.groupBy({ by: ["territorySlug"], where: { status: { in: ["capturado", "contatado", "interessado", "assinante", "inadimplente"] } } }),
    ]);
    const todasCidadesDemanda = [...new Set([...comPedido, ...comFila].map(g => g.territorySlug))].sort();
    const cidadesDemanda = todasCidadesDemanda.slice(0, 100);
    // Sequencial: até 100 cidades com ~5 consultas cada não podem esgotar o pool de conexões.
    const demandaPorCidade = [];
    for (const cidade of cidadesDemanda) {
      const d = await avaliarDemandaCidade(prisma, cidade);
      demandaPorCidade.push({ cidade, pedidosValidos: d.pedidosValidos, soCopia: d.soCopia, minimo: d.minimo, janelaDias: d.janelaDias,
        liberada: d.liberada, motivo: d.motivo, origemManual: d.origemManual,
        pedidosAguardando: await contarPedidosAguardando(prisma, cidade),
        naFila: await prisma.professional.count({ where: { territorySlug: cidade, verifiedAt: { not: null }, status: "capturado" } }) });
    }
    const ultima = await prisma.systemState.findUnique({ where: { key: "jobs:lastRunAt" } });
    // WhatsApp: última sondagem da Meta, validade do token e sinais de tráfego real. Só estado, datas e
    // contagens — nenhum número de telefone. `ultimaMensagemRecebida` cobre só 2 dias (o registro é apagado).
    const [sonda, tokenWhatsapp, ultimaEntrada, ultimoEnvio, emRevisao24h] = await Promise.all([
      lerEstadoSonda(prisma).catch(() => null), lerEstadoToken(prisma).catch(() => null),
      prisma.contatoWhatsapp.aggregate({ _max: { ultimaEntradaEm: true } }),
      prisma.outboundMessage.aggregate({ _max: { updatedAt: true }, where: { state: { in: ["SENT", "DELIVERED"] } } }),
      prisma.outboundMessage.count({ where: { state: "REVIEW", updatedAt: { gte: new Date(Date.now() - 86400000) } } }),
    ]);
    const anuncios = await resumoAtivacaoAds(prisma);
    return NextResponse.json({ ok: true, attentionRequired: !!(outbox.length || billing.length || receipts.length || entregas.length || notasPendentes.length), entregas, notasPendentes,
      pedidosAguardando, pedidosSemFila: pedidosAguardando.filter(p => !p.assinante && !p.naFila && !p.convidados).length,
      demandaPorCidade, demandaMayHaveMore: todasCidadesDemanda.length > cidadesDemanda.length,
      worker: { ultimaExecucao: ultima?.value ?? null },
      whatsapp: { situacao: situacaoPublicaWhatsapp(sonda), sonda, token: tokenWhatsapp,
        ultimaMensagemRecebida: ultimaEntrada._max.ultimaEntradaEm?.toISOString() ?? null,
        ultimoEnvioAceito: ultimoEnvio._max.updatedAt?.toISOString() ?? null, emRevisao24h,
        alertaPorEmailConfigurado: alertaExternoConfigurado() },
      anuncios,
      experimentos,
      limitPerSection: 50, mayHaveMore: [outbox, billing, receipts].some(rows => rows.length === 50), outbox, billing, receipts,
      // Disjuntor da cobrança (fase 6): estado atual e se o env de pausa dura está ligado.
      cobrancaDisjuntor: { pausado: !!disjuntor?.pausado || process.env.COBRANCA_DISJUNTOR_PAUSADA === "true",
        porEstado: disjuntor, envForcaPausa: process.env.COBRANCA_DISJUNTOR_PAUSADA === "true" },
      seoNoindexForcado: noindexForcado,
      safeguards: { billingEnabled: process.env.ASAAS_BILLING_ENABLED === "true",
        financialMessagesEnabled: process.env.WHATSAPP_BILLING_TEMPLATES_ENABLED === "true",
        overduePolicyConfigured: process.env.ASAAS_OVERDUE_POLICY === "pause_cancel_after_7_days",
        overdueAutoCancelEnabled: process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED === "true",
        payerNoticesEnabled: process.env.ASAAS_NOTIFICACOES_CLIENTE === "true",
        ownerAlertConfigured: !!process.env.OWNER_ALERT_WHATSAPP,
        demandaMinimaPedidos: demandaMinimaPedidos(), demandaJanelaDias: janelaDias,
        cidadesLiberadasPorVariavel: [...cidadesLiberadasPorVariavel()] },
    }, { headers });
  } catch { return NextResponse.json({ ok: false }, { status: 503, headers }); }
}

/**
 * Ações do operador:
 *  - "pausar_cobranca" | "retomar_cobranca" (fase 6): disjuntor da cobrança. Token do worker/operador.
 *  - "testar_alerta_email": envia um e-mail de teste pelo canal de alerta fora do WhatsApp.
 *  - "ajuste_credito" (fase 12): ajuste manual de créditos. body: { professionalId, delta, motivo }.
 *  - "ligar_experimento" | "desligar_experimento" (fase 12): liga/desliga um experimento registrado.
 *      body: { chave, percentualHoldout? }. Padrão desligado; só o DONO liga.
 *
 * Autorização: o token do worker (INTERNAL_JOB_TOKEN) autoriza o disjuntor. As ações sensíveis do dono
 * (ajuste de crédito e ligar/desligar experimento) exigem o token do dono (OWNER_OPERATIONS_TOKEN) QUANDO
 * ele estiver configurado — o token do worker, por si, NÃO pode mexer nelas. Sem OWNER_OPERATIONS_TOKEN
 * definido, caem no token do worker (padrão seguro, comportamento anterior). O holdout mínimo é 10% (a
 * garantia do experimento desta fase): não é possível zerá-lo por aqui.
 * O env COBRANCA_DISJUNTOR_PAUSADA=true continua tendo prioridade (pausa dura) e não é alterado por aqui.
 */
export async function POST(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const auth = req.headers.get("authorization");
  const jobTok = process.env.INTERNAL_JOB_TOKEN;
  const ownerTok = process.env.OWNER_OPERATIONS_TOKEN;
  const isJob = !!jobTok && segredoIgual(auth, `Bearer ${jobTok}`);
  const isOwner = !!ownerTok && segredoIgual(auth, `Bearer ${ownerTok}`);
  if (!isJob && !isOwner) return NextResponse.json({ ok: false }, { status: 403, headers });
  // Ações sensíveis do dono: exigem o token do dono quando ele existe; senão, caem no token do worker.
  const donoAutorizado = ownerTok ? isOwner : isJob;
  let body: { acao?: unknown; operador?: unknown; professionalId?: unknown; delta?: unknown; motivo?: unknown; chave?: unknown; percentualHoldout?: unknown; cidades?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "payload_invalido" }, { status: 400, headers }); }

  // Teste do alerta por e-mail: manda UMA mensagem fixa (sem dado nenhum do sistema) para conferir que a
  // chave, o remetente e o destinatário funcionam antes de precisar deles. Token do worker ou do dono.
  if (body?.acao === "testar_alerta_email") {
    if (!alertaExternoConfigurado()) return NextResponse.json({ ok: false, error: "alerta_email_nao_configurado" }, { status: 400, headers });
    const enviado = await enviarAlertaExterno("Teste do alerta por e-mail",
      "Este é um teste pedido pelo operador. Se você recebeu, o alerta fora do WhatsApp do PedreirosBR está funcionando.");
    return NextResponse.json({ ok: enviado, ...(enviado ? {} : { error: "envio_recusado" }) }, { status: enviado ? 200 : 502, headers });
  }

  // Disjuntor SEO (fase 13): define a lista de cidades em noindex forçado. body: { cidades: string[] }.
  // Lista vazia limpa o disjuntor. Só slugs de cidade válidos são guardados. Ação do dono.
  if (body?.acao === "seo_noindex_forcado") {
    if (!donoAutorizado) return NextResponse.json({ ok: false, error: "requer_token_do_dono" }, { status: 403, headers });
    if (!Array.isArray(body.cidades) || !body.cidades.every((x) => typeof x === "string")) {
      return NextResponse.json({ ok: false, error: "cidades_invalidas" }, { status: 400, headers });
    }
    const por = typeof body.operador === "string" && body.operador.trim() ? body.operador.trim() : "operador";
    try {
      const lista = await definirNoindexForcado(prisma, body.cidades as string[], por);
      return NextResponse.json({ ok: true, seoNoindexForcado: lista }, { headers });
    } catch { return NextResponse.json({ ok: false }, { status: 503, headers }); }
  }

  // Ajuste manual de créditos (fase 12): ±N, com motivo obrigatório; nunca deixa o saldo negativo.
  if (body?.acao === "ajuste_credito") {
    if (!donoAutorizado) return NextResponse.json({ ok: false, error: "requer_token_do_dono" }, { status: 403, headers });
    if (typeof body.professionalId !== "string" || !Number.isInteger(body.delta) || typeof body.motivo !== "string") {
      return NextResponse.json({ ok: false, error: "ajuste_invalido" }, { status: 400, headers });
    }
    try {
      const r = await ajusteOperador(body.professionalId, body.delta as number, body.motivo);
      return NextResponse.json(r, { status: r.ok ? 200 : 400, headers });
    } catch { return NextResponse.json({ ok: false }, { status: 503, headers }); }
  }

  // Ligar/desligar um experimento registrado (fase 12). Só chaves conhecidas; padrão desligado; só o dono.
  if (body?.acao === "ligar_experimento" || body?.acao === "desligar_experimento") {
    if (!donoAutorizado) return NextResponse.json({ ok: false, error: "requer_token_do_dono" }, { status: 403, headers });
    const chave = typeof body.chave === "string" ? body.chave : "";
    if (!EXPERIMENTOS[chave]) return NextResponse.json({ ok: false, error: "experimento_desconhecido" }, { status: 400, headers });
    const ligar = body.acao === "ligar_experimento";
    // Holdout mínimo de 10% (garantia desta fase): um valor abaixo de 10 é recusado, não aceito nem zerado.
    let holdout: number | undefined;
    if (body.percentualHoldout !== undefined) {
      if (!Number.isInteger(body.percentualHoldout) || (body.percentualHoldout as number) < 10 || (body.percentualHoldout as number) > 90) {
        return NextResponse.json({ ok: false, error: "holdout_invalido" }, { status: 400, headers });
      }
      holdout = body.percentualHoldout as number;
    }
    try {
      const row = await prisma.experimento.upsert({
        where: { chave },
        create: { chave, ligado: ligar, percentualHoldout: holdout ?? 10 },
        update: { ligado: ligar, ...(holdout !== undefined ? { percentualHoldout: holdout } : {}) },
      });
      return NextResponse.json({ ok: true, experimento: { chave: row.chave, ligado: row.ligado, percentualHoldout: row.percentualHoldout, implementado: EXPERIMENTOS[chave].implementado } }, { headers });
    } catch { return NextResponse.json({ ok: false }, { status: 503, headers }); }
  }

  if (body?.acao !== "pausar_cobranca" && body?.acao !== "retomar_cobranca") {
    return NextResponse.json({ ok: false, error: "acao_invalida" }, { status: 400, headers });
  }
  const por = typeof body.operador === "string" && body.operador.trim() ? body.operador.trim() : "operador";
  const pausar = body.acao === "pausar_cobranca";
  try {
    const disjuntor = await definirDisjuntor(prisma, pausar, por);
    // Aviso ao operador (quando configurado) de que a cobrança foi pausada/retomada, por quem e quando.
    const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
    if (operador) {
      await prisma.outboundMessage.create({ data: {
        key: `alert:disjuntor:${disjuntor.em}`, recipient: operador, kind: "TEXT",
        payload: { text: `PedreirosBR — operador: a cobrança foi ${pausar ? "PAUSADA" : "RETOMADA"} por ${disjuntor.por} em ${disjuntor.em}. ${pausar ? "Nenhuma cobrança nova nem oferta paga é emitida enquanto estiver pausada; as já emitidas seguem conciliando." : "A cobrança voltou ao normal."}` },
      } }).catch(() => {});
    }
    return NextResponse.json({ ok: true, cobrancaDisjuntor: { ...disjuntor, envForcaPausa: process.env.COBRANCA_DISJUNTOR_PAUSADA === "true" } }, { headers });
  } catch { return NextResponse.json({ ok: false }, { status: 503, headers }); }
}
