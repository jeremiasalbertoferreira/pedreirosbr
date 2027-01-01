import { NextRequest, NextResponse } from "next/server";
import { segredoIgual } from "../../../../lib/webhook-security";
import { prisma } from "../../../../lib/db";
import { processarOutbox } from "../../../../lib/outbox";
import { distribuirLead } from "../../../../lib/distribuicao";
import { expirarConvites, notificarFilaCidade } from "../../../../lib/fila";
import { processarInadimplencia } from "../../../../lib/asaas";
import { inicioDaJanelaDeEntrega, expirarPedidosAntigos } from "../../../../lib/pedidos";
import { expirarOfertasPagas, expirarEntregasVencidas } from "../../../../lib/modelo-novo";
import { expirarExtras } from "../../../../lib/extras";
import { limparAguardandoExpiradas } from "../../../../lib/perfil-publico/fotos";
import { expirarEscoposAntigos } from "../../../../lib/escopo";
import { carregarDisjuntor } from "../../../../lib/disjuntor";
import { rodarRetencaoLgpdSeDevido } from "../../../../lib/retencao";
import { carregarQualidadeWhatsapp, monitorarQualidadeWhatsappSeDevido } from "../../../../lib/metricas/whatsapp-qualidade";
import { perguntarFechamentosDevidos } from "../../../../lib/metricas/fechamento";
import { processarAlertasSeDevido } from "../../../../lib/metricas/alertas";
import { atualizarCelulasSeDevido } from "../../../../lib/celulas/worker";
import { processarCaptacoesPendentes, limparCaptacaoAntiga, recuperarListaOperador } from "../../../../lib/captacao";
import { enfileirarRecrutamentoPendente } from "../../../../lib/captacao/recrutamento";
import { rodarWorkerAnuncios } from "../../../../lib/anuncios/worker";
import { carregarAtivacaoAds, avaliarAtivacaoAds } from "../../../../lib/anuncios/ativacao";
import { sondarWhatsappSeDevido } from "../../../../lib/metricas/whatsapp-sonda";
import { alertarForaDoWhatsappUmaVez, limparAlertasExternosAntigos } from "../../../../lib/alerta-externo";

/** Limite de segurança de pedidos distribuídos por execução do worker. */
function maxDistribuicaoPorExecucao(): number {
  const n = Number(process.env.DISTRIBUICAO_MAX_POR_EXECUCAO ?? "1000");
  return Number.isInteger(n) && n >= 1 ? n : 1000;
}

export async function POST(req: NextRequest) {
  if (!segredoIgual(req.headers.get("authorization"), process.env.INTERNAL_JOB_TOKEN ? `Bearer ${process.env.INTERNAL_JOB_TOKEN}` : undefined)) return NextResponse.json({ ok: false }, { status: 403 });
  try {
    // Disjuntor da cobrança (fase 6): recarrega o estado do SystemState para o cache do processo antes de
    // qualquer decisão de emissão desta execução.
    await carregarDisjuntor(prisma);
    // Qualidade do WhatsApp (fase 7): recarrega o estado de suspensão de mensagens não transacionais
    // (RED/flag) antes de qualquer envio iniciado pela empresa (D+14, convites) nesta execução.
    await carregarQualidadeWhatsapp(prisma);
    // Vitrine de anúncios no modo "demanda": recarrega a decisão guardada para o cache do processo.
    await carregarAtivacaoAds(prisma);
    // Sonda do WhatsApp: roda CEDO (antes das etapas que podem abortar a execução) e nunca lança. Confere se
    // a Meta ainda aceita o token e o número; em falha avisa por e-mail, não pelo próprio WhatsApp.
    await sondarWhatsappSeDevido(prisma);
    // Retenção da captação (fase 16): roda CEDO, antes das etapas que podem abortar a execução (distribuição,
    // outbox, Places) — assim a remoção do conteúdo do Google não fica refém de uma falha anterior. Apaga
    // cache > 30 dias, o conteúdo do Google de candidatos não cadastrados 30 dias após obtido (fica só
    // place_id/status/datas/chaves do pedido), deixa os cadastrados só com o vínculo ao cadastro e remove as
    // mensagens companheiras vencidas. Idempotente, em lotes, cada etapa isolada; nunca quebra o worker.
    await limparCaptacaoAntiga();
    await processarInadimplencia();
    // Modelo novo: libera ofertas paradas (24 h) e cancela ofertas de pedidos já vencidos (7 dias).
    await expirarOfertasPagas();
    await expirarEntregasVencidas();
    // Extras do profissional (fase 19): expira destaque/prioridade vencidos e cancela cobranças de extra
    // não pagas em 24 h (como a cobrança por contato). Nunca mexe no telefone de cliente.
    await expirarExtras();
    // Pedido que passou do prazo de entrega vira EXPIRED: nunca é repassado e os dados não vão a ninguém.
    await expirarPedidosAntigos(prisma);
    // Percorre a fila inteira em lotes (cursor por id), até acabar ou atingir o limite de segurança
    // por execução — não só os 50 mais antigos. Pedido que fica sem profissional segue aguardando.
    const maxDistribuir = maxDistribuicaoPorExecucao();
    let distribuidos = 0;
    let cursor: string | undefined;
    for (;;) {
      const lote = await prisma.lead.findMany({
        where: { verifiedAt: { not: null }, consentAt: { not: null }, deliveryState: "WAITING_PROFESSIONAL", createdAt: { gte: inicioDaJanelaDeEntrega() } },
        orderBy: { id: "asc" }, take: 200, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), select: { id: true },
      });
      if (!lote.length) break;
      for (const lead of lote) { await distribuirLead({ leadId: lead.id }); if (++distribuidos >= maxDistribuir) break; }
      cursor = lote[lote.length - 1].id;
      if (lote.length < 200 || distribuidos >= maxDistribuir) break;
    }
    await expirarConvites();
    const cities = await prisma.territory.findMany({ where: { assinaturaAtiva: true }, take: 100 });
    for (const city of cities) await notificarFilaCidade(city.slug);
    let result = await processarOutbox();
    // Captação sob demanda (fase 15): drena os jobs CAPTACAO (busca no Places, até 8 s cada) SÓ aqui, no
    // worker — nunca no webhook. A mensagem companheira enfileirada sai no próximo passo do outbox.
    await processarCaptacoesPendentes();
    // Fase 17: recuperação ÚNICA das companheiras em REVIEW (reenfileira pela lista do modelo) e
    // enfileiramento do recrutamento automático (candidatos sugeridos de pedidos abertos, atrás da flag).
    await recuperarListaOperador();
    await enfileirarRecrutamentoPendente();
    // Segunda passada do outbox NO MESMO ciclo: envia a lista ao operador (modelo) e os convites do
    // recrutamento recém-enfileirados, sem esperar o próximo worker. O teto/horário são aplicados no envio.
    // incluirRecrutamento: convites de candidato só saem pelo WORKER (nunca pelo webhook).
    result = await processarOutbox({ incluirRecrutamento: true });
    await prisma.requestLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.verificationRequest.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 86400000) } } });
    // Sessões do painel do operador (fase 7) expiradas: sem utilidade, apaga.
    await prisma.painelSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.messageDelivery.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 30 * 86400000) } } });
    // Janela de 24h: registro de contato sem utilidade (mais de 2 dias) é apagado. Guarda só número e instante.
    await prisma.contatoWhatsapp.deleteMany({ where: { ultimaEntradaEm: { lt: new Date(Date.now() - 2 * 86400000) } } });
    // Fotos aguardando aceite (sem o SIM) por mais de 24h: apaga os bytes do banco, mantém a auditoria.
    await limparAguardandoExpiradas();
    // Escopo do cliente (fase 11) sem atividade por mais de 24h: EXPIRADO e fotos apagadas. Sem efeito colateral.
    await expirarEscoposAntigos();
    // Pedido que nunca foi confirmado pelo WhatsApp não tem finalidade: o telefone é apagado em 7 dias.
    await prisma.lead.deleteMany({ where: { verifiedAt: null, createdAt: { lt: new Date(Date.now() - 7 * 86400000) } } });
    // Medição de origem/cliques: sem identificador, mas não precisa ficar para sempre. Guardada por 13 meses.
    await prisma.eventoTrafego.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 395 * 86400000) } } });
    // Retenção LGPD (fase 6): no máximo 1x/dia, anonimiza o telefone/descrição de pedidos sem finalidade.
    await rodarRetencaoLgpdSeDevido(prisma);
    // Fase 7 — medição de verdade:
    // 1) Monitor de qualidade do WhatsApp (1x/dia): consulta a Graph API e avisa o operador na mudança.
    await monitorarQualidadeWhatsappSeDevido(prisma);
    // 2) Pergunta D+14 "fechou?" às entregas que completaram 14 dias (não transacional: respeita o disjuntor).
    await perguntarFechamentosDevidos(prisma);
    // 3) Alertas automáticos do painel ("kills"), 1x/dia, só na mudança de estado.
    await processarAlertasSeDevido(prisma);
    // Fase 13 — máquina de estados das células cidade × ofício (1x/dia): recalcula estados de dados reais
    // e grava o histórico das transições. Nunca quebra o worker (engole erros internamente).
    await atualizarCelulasSeDevido(prisma);
    // Vitrine no modo "demanda": liga sozinha (e fica ligada) quando há cidades suficientes com demanda real.
    await avaliarAtivacaoAds(prisma);
    // Fase 20 — vitrine de anúncios: renovação de patrocínio, agregação diária, limpeza de eventos > 90 dias
    // e reconciliação de recargas antigas. Nunca chama o Asaas aqui; nunca quebra o worker.
    await rodarWorkerAnuncios();
    // Mensagens já enviadas/entregues podem carregar o telefone do cliente (payload/recipient): apaga as
    // terminais antigas para a cópia não sobreviver indefinidamente. Ativas (PENDING/SENDING) ficam; REVIEW
    // fica por mais tempo (precisa de conferência) e depois também sai.
    const diasMsg = 30 * 86400000;
    await prisma.outboundMessage.deleteMany({ where: { state: { in: ["SENT", "DELIVERED"] }, updatedAt: { lt: new Date(Date.now() - diasMsg) } } });
    await prisma.outboundMessage.deleteMany({ where: { state: { in: ["REVIEW", "FAILED"] }, updatedAt: { lt: new Date(Date.now() - 3 * diasMsg) } } });
    // Reservas dos alertas por e-mail (só evitam repetição): 30 dias.
    await limparAlertasExternosAntigos(prisma);
    // Sinal de vida: /api/health e o diagnóstico mostram quando o worker rodou pela última vez.
    const agora = new Date().toISOString();
    await prisma.systemState.upsert({ where: { key: "jobs:lastRunAt" }, create: { key: "jobs:lastRunAt", value: agora }, update: { value: agora } });
    return NextResponse.json({ ok: true, ...result });
  } catch {
    // O worker abortou: /api/health passa a mostrar "parado" em 10 min, mas ninguém é avisado. Um e-mail
    // por dia (se configurado), sem detalhe do erro. Se o próprio banco caiu, este aviso também não sai.
    await alertarForaDoWhatsappUmaVez(prisma, `worker:falha:${new Date().toISOString().slice(0, 10)}`,
      "O worker falhou",
      "Uma execução do worker (/api/internal/jobs) terminou com erro hoje. Entregas, convites e limpezas podem estar parados.\n\n" +
      "Confira /api/health (campo worker) e os logs do container no Coolify. Este aviso sai no máximo uma vez por dia.").catch(() => {});
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
