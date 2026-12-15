import { NextRequest, NextResponse } from "next/server";
import { prisma } from "../../../../lib/db";
import { lerCorpoLimitado, segredoIgual } from "../../../../lib/webhook-security";
import { getCidade } from "../../../../lib/data/cidades";
import { processarUmaVez } from "../../../../lib/webhook-receipt";
import { entregarPagamentoConfirmado, registrarPagamentoParaConciliacao } from "../../../../lib/modelo-novo";
import { ativarPagamentoExtra, desativarExtraPorEstorno } from "../../../../lib/extras";
import { processarRecargaAnuncio } from "../../../../lib/anuncios/webhook";
import { registrarNotaFiscal } from "../../../../lib/nfse";
import { assinaturaValorCentavos } from "../../../../lib/proposta";
import { registrarEventoNegocio, type EntradaEvento } from "../../../../lib/metricas/eventos";

export const runtime = "nodejs";
const supported = new Set(["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED", "PAYMENT_OVERDUE", "PAYMENT_DELETED", "PAYMENT_REFUNDED", "SUBSCRIPTION_DELETED"]);

function validDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

type Event = {
  id: string; event: string; dateCreated: string;
  payment?: { id?: string; subscription?: string; customer?: string; externalReference?: string; dueDate?: string; value?: number };
  subscription?: { id?: string; customer?: string; externalReference?: string };
};

/** Recebimento + mudança de estado na mesma transação. Nenhum efeito externo no commit. */
export async function POST(req: NextRequest) {
  if (!segredoIgual(req.headers.get("asaas-access-token"), process.env.ASAAS_WEBHOOK_TOKEN)) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }
  let body: Event;
  try {
    body = JSON.parse((await lerCorpoLimitado(req)).toString("utf8"));
    if (!body || typeof body.event !== "string") throw new Error("payload_invalido");
    if (!supported.has(body.event)) return NextResponse.json({ ok: true, ignorado: "evento_nao_utilizado" });
    if (typeof body.id !== "string" || !body.id || body.id.length > 512 ||
        typeof body.dateCreated !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(body.dateCreated)) throw new Error("payload_invalido");
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const cancelled = body.event === "SUBSCRIPTION_DELETED";
  const object = cancelled ? body.subscription : body.payment;
  const subscriptionId = cancelled ? body.subscription?.id : body.payment?.subscription;
  // Cobrança avulsa (sem assinatura): pode ser o contato de cliente do modelo novo (fase 3) se o
  // externalReference bater com uma LeadDelivery. Caso contrário, é de outro sistema e é ignorada.
  if (!cancelled && object && !subscriptionId) {
    return processarCobrancaAvulsa(body);
  }
  if (typeof subscriptionId !== "string" || !subscriptionId || !object ||
      typeof object.id !== "string" || typeof object.customer !== "string") {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const eventObjectId = object.id;
  // Funil (fase 7): coletado dentro da transação, gravado DEPOIS do commit (nunca segura a transação).
  const eventosFunil: EntradaEvento[] = [];
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.webhookReceipt.createMany({
        data: [{ provider: "asaas", eventId: body.id, state: "DONE" }], skipDuplicates: true,
      });
      if (!claimed.count) {
        const resumed = await tx.webhookReceipt.updateMany({ where: { provider: "asaas", eventId: body.id, state: "FAILED" }, data: { state: "DONE" } });
        if (!resumed.count) return;
      }
      // Serializar eventos concorrentes de uma mesma assinatura.
      await tx.$queryRaw`SELECT "professionalId" FROM "BillingSubscription" WHERE "subscriptionId" = ${subscriptionId} FOR UPDATE`;
      const billing = await tx.billingSubscription.findUnique({ where: { subscriptionId } });
      if (!billing && !object.externalReference) return; // não pertence a uma cobrança identificada pelo projeto
      if (!billing && typeof object.externalReference === "string") {
        const owner = await tx.professional.findUnique({ where: { id: object.externalReference } });
        if (!owner) return; // assinatura de outro sistema, sem vínculo local
      }
      if (!billing || billing.environment !== process.env.ASAAS_ENV || billing.customerId !== object.customer ||
          (object.externalReference && object.externalReference !== billing.professionalId)) {
        throw new Error("assinatura_nao_reconciliada");
      }
      if (billing.state === "CANCELLED") return; // evento de pagamento não ressuscita cancelamento
      if (billing.state !== "READY") throw new Error("assinatura_pendente");
      const paid = body.event === "PAYMENT_RECEIVED" || body.event === "PAYMENT_CONFIRMED";
      const overdue = body.event === "PAYMENT_OVERDUE";
      let dueDate: string | undefined;
      if (!cancelled) {
        const previous = await tx.billingPayment.findUnique({ where: { paymentId: object.id } });
        if (previous && previous.professionalId !== billing.professionalId) throw new Error("fatura_divergente");
        dueDate = body.payment?.dueDate ?? previous?.dueDate;
        // Só validar faturas do projeto: eventos de outras integrações continuam ignorados.
        if (!validDate(dueDate)) throw new Error("vencimento_nao_reconciliado");
        if (previous && previous.dueDate !== dueDate) throw new Error("vencimento_alterado_requer_revisao");
        if (previous && body.dateCreated < previous.lastEventCreated) return;
        // Estorno/exclusão são terminais por fatura; atraso tardio não desfaz pagamento.
        if (previous && ["REFUNDED", "DELETED"].includes(previous.state)) return;
        if (overdue && previous?.state === "PAID") return;
        const state = paid ? "PAID" : overdue ? "OVERDUE" : body.event === "PAYMENT_REFUNDED" ? "REFUNDED" : "DELETED";
        await tx.billingPayment.upsert({ where: { paymentId: object.id },
          create: { paymentId: eventObjectId, professionalId: billing.professionalId, dueDate, state, lastEventCreated: body.dateCreated },
          update: { state, lastEventCreated: body.dateCreated },
        });
        // NFS-e (fase 6): registra a pendência de TODA fatura paga, idempotente (paymentId único), antes
        // dos early-returns de ciclo — mesmo um ciclo antigo pago precisa de nota. Não altera a entrega.
        if (paid) {
          const valorMensal = billing.valorCentavos ?? assinaturaValorCentavos();
          const novaNota = await registrarNotaFiscal(tx, { origem: "MENSALIDADE", paymentId: eventObjectId, valorCentavos: valorMensal, professionalId: billing.professionalId });
          // Funil (fase 7): receita por paymentId, UMA vez (a nota só nasce uma vez por fatura), antes dos
          // early-returns de ciclo — um ciclo antigo pago também entra na receita. Independe da entrega.
          if (novaNota) eventosFunil.push({ tipo: "pagamento_confirmado", territorySlug: billing.territorySlug, professionalId: billing.professionalId, valorCentavos: valorMensal, dados: { oferta: "assinatura" } });
        }
        // Compare ciclos pelo vencimento, não pelo horário de chegada/confirmação.
        if (billing.latestPaymentDueDate && dueDate < billing.latestPaymentDueDate) return;
        if (billing.latestPaymentDueDate === dueDate && billing.latestPaymentId && billing.latestPaymentId !== object.id) throw new Error("duas_faturas_mesmo_ciclo");
        // Exclusão/estorno de fatura futura não cancela um período já pago.
        if (!paid && !overdue && billing.activePaymentId !== object.id) return;
        // Contas legadas sem histórico precisam de conciliação antes de substituir o ciclo.
        if (!billing.latestPaymentDueDate && billing.activePaymentId && billing.activePaymentId !== object.id) throw new Error("ciclo_legado_requer_revisao");
        if (overdue && process.env.ASAAS_OVERDUE_POLICY !== "pause_cancel_after_7_days") throw new Error("politica_atraso_nao_configurada");
      }
      const professional = await tx.professional.findUniqueOrThrow({ where: { id: billing.professionalId } });
      if (professional.territorySlug !== billing.territorySlug) throw new Error("territorio_divergente");
      await tx.billingSubscription.update({ where: { professionalId: billing.professionalId }, data: {
        state: cancelled ? "CANCELLED" : "READY",
        ...(cancelled ? { cancellationState: "CONFIRMED" } : {}),
        activePaymentId: paid ? object.id : null,
        lastEventCreated: body.dateCreated,
        ...(!cancelled ? { latestPaymentId: object.id, latestPaymentDueDate: dueDate } : {}),
        // Sete dias completos a partir do primeiro atraso processado; duplicatas não prorrogam.
        overdueSince: overdue ? billing.overdueSince ?? new Date().toISOString() : null,
      } });
      await tx.professional.update({ where: { id: billing.professionalId }, data: {
        status: cancelled ? "cancelado" : paid ? "assinante" : overdue ? "inadimplente" : "interessado",
        // O pagamento NÃO liga/religa recebePedidos: a preferência do profissional é preservada (quem deu
        // PARAR PEDIDOS continua pausado). No modelo novo quem assina já estava recebendo (esgotou os
        // grátis), então a assinatura não precisa reativar nada.
      } });
      if (cancelled) await tx.territorySeat.deleteMany({ where: { professionalId: billing.professionalId, territorySlug: billing.territorySlug } });
      await tx.territoryEvent.create({ data: {
        territorySlug: billing.territorySlug, tipo: "profissional",
        meta: { acao: cancelled ? "assinatura_cancelada" : paid ? "virou_assinante" : overdue ? "mensalidade_atrasada" : "pagamento_estornado", eventId: body.id, subscriptionId },
      } });
      // Funil de negócio (fase 7): assinatura cancelada. A receita (pagamento_confirmado) já foi
      // registrada acima, por paymentId, uma única vez.
      if (cancelled) eventosFunil.push({ tipo: "assinatura_cancelada", territorySlug: billing.territorySlug, professionalId: billing.professionalId });
      if (cancelled || (paid && professional.status !== "assinante")) {
        const city = getCidade(billing.territorySlug);
        const label = city ? `${city.nome}/${city.uf}` : billing.territorySlug;
        await tx.outboundMessage.createMany({ data: [{
          key: cancelled ? `billing:cancelled:${subscriptionId}` : `billing:paid:${subscriptionId}:${object.id}`,
          recipient: professional.whatsapp, kind: "BILLING",
          payload: { professionalId: professional.id, subscriptionId, paymentId: object.id,
            action: cancelled ? "CANCELLED" : "PAID",
            text: cancelled ? `Cancelamento confirmado. Sua assinatura para ${label} foi encerrada no PedreirosBR. Este cancelamento não realiza estorno automático de pagamentos já feitos.`
              : `Pagamento confirmado! Sua assinatura para ${label} foi ativada no PedreirosBR. Para solicitar cancelamento, envie CANCELAR ASSINATURA.`,
          },
        }], skipDuplicates: true });
      }
    });
  } catch {
    // Não confirmar processamento que não foi commitado. Permitir retry/reconciliação.
    // Só metadados; nunca sobrescrever DONE de processamento concorrente bem-sucedido.
    await prisma.webhookReceipt.upsert({ where: { provider_eventId: { provider: "asaas", eventId: body.id } },
      create: { provider: "asaas", eventId: body.id, state: "FAILED" }, update: {},
    }).catch(() => {});
    console.error("[webhook/asaas] processamento pendente; revisar vinculo ou banco");
    return NextResponse.json({ ok: false }, { status: 503 });
  }
  for (const ev of eventosFunil) await registrarEventoNegocio(ev);
  return NextResponse.json({ ok: true });
}

/**
 * Cobrança avulsa Pix: contato de cliente (fase 3). Entrega o telefone ao profissional só quando o
 * pagamento é confirmado e o pedido ainda vale; caso contrário o próprio entregarPagamentoConfirmado
 * marca em revisão e avisa o operador (estorno manual). Idempotente via WebhookReceipt. Cobranças de
 * outros sistemas (sem LeadDelivery correspondente) seguem ignoradas.
 */
async function processarCobrancaAvulsa(body: Event) {
  const pay = body.payment;
  if (!pay || typeof pay.id !== "string" || typeof pay.customer !== "string") {
    return NextResponse.json({ ok: true, ignorado: "cobranca_avulsa" });
  }
  const payId = pay.id;
  const ref = typeof pay.externalReference === "string" ? pay.externalReference : null;
  // Extra do profissional (fase 19): externalReference "extra:<ExtraCompra.id>". Fluxo isolado — nunca
  // libera telefone de cliente. A COMPRA é identificada pelo paymentId gravado (autoritativo e único); se
  // não houver, pela ref. A ATIVAÇÃO ainda exige que a ref aponte para ESTA compra (vínculo completo).
  const refExtraId = ref && ref.startsWith("extra:") ? ref.slice("extra:".length) : null;
  const extraPorPagamento = await prisma.extraCompra.findFirst({ where: { paymentId: pay.id }, select: { id: true } });
  if (refExtraId || extraPorPagamento) {
    return processarPagamentoExtra(body, extraPorPagamento?.id ?? refExtraId!, refExtraId);
  }
  // Recarga de anúncio (fase 20): externalReference "anuncio:<AnuncioRecarga.id>". Ramo isolado — nunca
  // credita sem vínculo exato e nunca toca os demais ramos. A recarga é identificada pelo paymentId gravado
  // (autoritativo) ou pela ref. Idempotente via WebhookReceipt (processarUmaVez).
  const refRecargaId = ref && ref.startsWith("anuncio:") ? ref.slice("anuncio:".length) : null;
  const recargaPorPagamento = await prisma.anuncioRecarga.findFirst({ where: { paymentId: pay.id }, select: { id: true } });
  if (refRecargaId || recargaPorPagamento) {
    const caixa: { r: "ok" | "ignorado" | "retry" } = { r: "ignorado" };
    try {
      await processarUmaVez("asaas", body.id, async () => {
        caixa.r = await processarRecargaAnuncio(body, body.event, recargaPorPagamento?.id ?? refRecargaId!, refRecargaId);
      });
    } catch {
      console.error("[webhook/asaas] recarga de anúncio pendente; retry permitido");
      return NextResponse.json({ ok: false }, { status: 503 });
    }
    if (caixa.r === "retry") return NextResponse.json({ ok: false }, { status: 503 });
    return NextResponse.json({ ok: true });
  }
  // Correlaciona com uma cobrança NOSSA pelo paymentId gravado ou pelo externalReference (id da entrega).
  const entrega = await prisma.leadDelivery.findFirst({ where: { OR: [{ paymentId: pay.id }, ...(ref ? [{ id: ref }] : [])] } });
  // Não é nossa (conta compartilhada): ignora silenciosamente.
  if (!entrega || entrega.tipo !== "PAGO") return NextResponse.json({ ok: true, ignorado: "cobranca_avulsa" });
  const paid = body.event === "PAYMENT_RECEIVED" || body.event === "PAYMENT_CONFIRMED";
  if (!paid) return NextResponse.json({ ok: true, ignorado: "evento_nao_utilizado" }); // atraso/estorno: worker/diagnóstico cuidam
  // Vínculo EXATO para entregar: cobrança emitida, paymentId/cliente/valor conferindo.
  // Estrito (conta compartilhada): valor PRESENTE e igual ao persistido, e externalReference igual ao id da entrega.
  const valorConfere = typeof pay.value === "number" && entrega.valorCentavos != null && Math.round(pay.value * 100) === entrega.valorCentavos;
  const vinculoExato = entrega.cobrancaEstado === "EMITIDA" && entrega.paymentId === pay.id && ref === entrega.id &&
    !!entrega.customerId && entrega.customerId === pay.customer && valorConfere &&
    entrega.environment === process.env.ASAAS_ENV; // conta compartilhada: ambiente precisa bater
  try {
    // Pagamento correlacionado mas sem vínculo exato (ex.: cobrança em REVIEW, paymentId não persistido,
    // valor/cliente divergente): NÃO entrega o telefone; registra em revisão e avisa o operador.
    await processarUmaVez("asaas", body.id, async () => {
      // NFS-e (fase 6): com vínculo exato o dinheiro entrou de fato — registra a pendência da nota mesmo que
      // a entrega vá a revisão (pedido vencido/revogado). Idempotente por paymentId. Não altera a entrega.
      if (vinculoExato && entrega.valorCentavos != null) {
        const novaNota = await registrarNotaFiscal(prisma, { origem: "PAGAMENTO_AVULSO", paymentId: payId, valorCentavos: entrega.valorCentavos, professionalId: entrega.professionalId });
        // Funil (fase 7): receita do contato por paymentId, UMA vez (a nota só nasce uma vez), INDEPENDENTE
        // de o telefone ser entregue — um Pix pago cujo pedido venceu vai a revisão, mas o dinheiro entrou.
        if (novaNota) {
          const lead = await prisma.lead.findUnique({ where: { id: entrega.leadId }, select: { territorySlug: true } });
          await registrarEventoNegocio({ tipo: "pagamento_confirmado", territorySlug: lead?.territorySlug ?? null, leadId: entrega.leadId, professionalId: entrega.professionalId, deliveryId: entrega.id, valorCentavos: entrega.valorCentavos, dados: { oferta: "paga" } });
        }
      }
      return vinculoExato ? entregarPagamentoConfirmado(entrega.id) : registrarPagamentoParaConciliacao(entrega.id);
    });
  } catch {
    console.error("[webhook/asaas] cobrança avulsa pendente; retry permitido");
    return NextResponse.json({ ok: false }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}

/**
 * Extra do profissional (fase 19): externalReference "extra:<id>". A compra é identificada pelo paymentId
 * (autoritativo); a ATIVAÇÃO exige o vínculo COMPLETO: paymentId + cliente + valor + ambiente conferindo E a
 * externalReference apontando para ESTA compra (`extra:<id>`). Pagamento correlacionado a esta cobrança (mesmo
 * paymentId) porém divergente → REVIEW, sem ativar. Evento sem correlação de paymentId com esta compra →
 * ignora (não é nossa). Estorno (PAYMENT_REFUNDED) com o mesmo paymentId desativa (terminal). Idempotente via
 * WebhookReceipt. Nunca libera telefone de cliente.
 */
async function processarPagamentoExtra(body: Event, extraId: string, refExtraId: string | null) {
  const pay = body.payment!;
  const e = await prisma.extraCompra.findUnique({ where: { id: extraId } });
  // Não é nossa (id desconhecido, conta compartilhada): ignora silenciosamente.
  if (!e) return NextResponse.json({ ok: true, ignorado: "extra_desconhecido" });
  const paid = body.event === "PAYMENT_RECEIVED" || body.event === "PAYMENT_CONFIRMED";
  const estornado = body.event === "PAYMENT_REFUNDED";
  if (!paid && !estornado) return NextResponse.json({ ok: true, ignorado: "evento_nao_utilizado" });
  const valorConfere = typeof pay.value === "number" && Math.round(pay.value * 100) === e.valorCentavos;
  // Correlação autoritativa: o paymentId desta cobrança foi gravado nesta compra.
  const mesmoPagamento = e.paymentId === pay.id;
  const vinculoBase = mesmoPagamento && !!e.customerId && e.customerId === pay.customer &&
    valorConfere && e.environment === process.env.ASAAS_ENV; // conta compartilhada: ambiente precisa bater
  // Ativar exige, além do vínculo, que a externalReference aponte para ESTA compra.
  const refOk = refExtraId === e.id;
  // Evento cuja cobrança NÃO é desta compra (paymentId diferente): não é correlação nossa → ignora.
  if (!mesmoPagamento) return NextResponse.json({ ok: true, ignorado: "extra_sem_correlacao" });
  try {
    await processarUmaVez("asaas", body.id, async () => {
      if (estornado) {
        if (vinculoBase) await desativarExtraPorEstorno(e.id);
        return;
      }
      if (vinculoBase && refOk) return ativarPagamentoExtra(e.id);
      // Pagamento desta cobrança (mesmo paymentId) porém divergente (cliente/valor/ambiente/ref): REVIEW,
      // sem ativar, SÓ enquanto a compra está em aberto (não mexe em estados terminais, p/ não colidir índice).
      if (["AGUARDANDO_CONFIRMACAO", "AGUARDANDO_CPF", "EMITINDO", "AGUARDANDO_PAGAMENTO"].includes(e.estado)) {
        await prisma.extraCompra.update({ where: { id: e.id }, data: { estado: "REVIEW" } });
      }
    });
  } catch {
    console.error("[webhook/asaas] pagamento de extra pendente; retry permitido");
    return NextResponse.json({ ok: false }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}
