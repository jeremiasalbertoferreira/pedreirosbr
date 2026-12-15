import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { avaliarDemandaCidade, reservaDispensaPortao } from "./demanda";
import { assinaturaValorCentavos, ofertaVagaCidadeHabilitada, precoPorClienteCentavos, pedidosGratisLimite } from "./proposta";
import { getCidade } from "./data/cidades";
import { disjuntorPausado, carregarDisjuntor } from "./disjuntor";
import { normalizarWhatsApp } from "./public-request";
import { podeRepassar } from "./repasse";
import { saldoCreditos } from "./creditos";
import { adsCobrancaHabilitada } from "./anuncios/config";

export function asaasConfigurado(): boolean {
  return !!process.env.ASAAS_API_KEY && ["sandbox", "production"].includes(process.env.ASAAS_ENV ?? "");
}

export function cobrancaAutomaticaHabilitada(): boolean {
  // Disjuntor da cobrança (fase 6): pausado, nenhuma cobrança NOVA é emitida nem oferta paga nasce.
  // É a UMA decisão — todos os pontos de emissão/oferta chamam esta função.
  return process.env.ASAAS_BILLING_ENABLED === "true" && asaasConfigurado() && !disjuntorPausado();
}

/**
 * Avisos do próprio Asaas ao pagador (fatura criada, vencimento, atraso).
 * O PedreirosBR só envia o link da primeira mensalidade; sem estes avisos o
 * assinante não é lembrado das seguintes. O Asaas pode cobrar por alguns canais
 * de aviso: confirme na conta antes de ligar.
 */
export function notificacoesAsaasHabilitadas(): boolean {
  return process.env.ASAAS_NOTIFICACOES_CLIENTE === "true";
}

/** Valor da assinatura em reais. Fonte única: src/lib/proposta.ts (ASSINATURA_VALOR_CENTAVOS,
 *  com fallback para o legado ASAAS_VALOR_ASSINATURA). Garante página e WhatsApp no mesmo número. */
export function valorAssinatura(): number {
  return assinaturaValorCentavos() / 100;
}

/**
 * Dias, depois do primeiro aviso de atraso, em que uma vaga reservada por quem
 * NUNCA pagou a primeira mensalidade continua presa. Quem já foi assinante segue
 * a regra de 7 dias. Sem isso, um "QUERO" sem pagamento segurava a cidade por
 * mais de uma semana enquanto havia pedido esperando.
 */
export function diasReservaSemPagamento(): number {
  const d = Number(process.env.ASAAS_RESERVA_DIAS_SEM_PAGAMENTO ?? "2");
  return Number.isFinite(d) && d >= 1 && d <= 7 ? d : 2;
}

async function asaasFetch<T>(path: string, init: RequestInit): Promise<T> {
  if (!asaasConfigurado()) throw new Error("asaas_nao_configurado");
  const base = process.env.ASAAS_ENV === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3";
  const resp = await fetch(`${base}${path}`, {
    ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { access_token: process.env.ASAAS_API_KEY!, "Content-Type": "application/json" },
  });
  // Não registrar respostas do provedor: podem conter CPF ou dados financeiros.
  if (!resp.ok) throw new Error(`asaas_http_${resp.status}`);
  return await resp.json() as T;
}

/** Exclusivamente pelo worker autenticado; habilitação separada e sem reenvio cego. */
export async function processarInadimplencia() {
  if (!asaasConfigurado() || process.env.ASAAS_OVERDUE_POLICY !== "pause_cancel_after_7_days" ||
      process.env.ASAAS_OVERDUE_AUTOCANCEL_ENABLED !== "true") return { evaluated: 0 };
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  const cutoffReserva = new Date(Date.now() - diasReservaSemPagamento() * 86400000).toISOString();
  const candidates = await prisma.billingSubscription.findMany({ where: {
    state: "READY", environment: process.env.ASAAS_ENV,
    cancellationState: null, professional: { status: "inadimplente" },
    OR: [
      { overdueSince: { lte: cutoff } },
      // Reserva que nunca teve mensalidade paga: prazo curto.
      { overdueSince: { lte: cutoffReserva }, payments: { none: { state: "PAID" } } },
    ],
  }, orderBy: { overdueSince: "asc" }, take: 1 }); // Até três chamadas de 10s; respeitar timeout do worker.
  let evaluated = 0;
  for (const candidate of candidates) {
    const billing = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "professionalId" FROM "BillingSubscription" WHERE "professionalId" = ${candidate.professionalId} FOR UPDATE`;
      const b = await tx.billingSubscription.findUnique({ where: { professionalId: candidate.professionalId }, include: { professional: true } });
      const jaPagou = !!b && await tx.billingPayment.count({ where: { professionalId: b.professionalId, state: "PAID" } }) > 0;
      const limite = jaPagou ? cutoff : cutoffReserva;
      if (!b || b.state !== "READY" || b.environment !== process.env.ASAAS_ENV || b.cancellationState ||
          !b.overdueSince || b.overdueSince > limite || b.activePaymentId || !b.latestPaymentId ||
          !b.subscriptionId || !b.customerId || !b.professional.verifiedAt ||
          b.professional.status !== "inadimplente" || b.professional.territorySlug !== b.territorySlug) return null;
      await tx.billingSubscription.update({ where: { professionalId: b.professionalId }, data: {
        cancellationState: "PROCESSING", cancellationRequestedAt: new Date(),
      } });
      return b;
    });
    if (!billing) continue;
    evaluated++;
    try {
      // Confira a fatura no provedor, pois um pagamento pode ter webhook atrasado.
      const payment = await asaasFetch<{ id?: string; customer?: string; subscription?: string; status?: string; dueDate?: string }>(
        `/payments/${encodeURIComponent(billing.latestPaymentId!)}`, { method: "GET" });
      if (payment.id !== billing.latestPaymentId || payment.customer !== billing.customerId ||
          payment.subscription !== billing.subscriptionId || payment.status !== "OVERDUE" ||
          payment.dueDate !== billing.latestPaymentDueDate) throw new Error("fatura_requer_reconciliacao");
      const subscription = await asaasFetch<{ id?: string; customer?: string; externalReference?: string }>(
        `/subscriptions/${encodeURIComponent(billing.subscriptionId!)}`, { method: "GET" });
      if (subscription.id !== billing.subscriptionId || subscription.customer !== billing.customerId ||
          subscription.externalReference !== billing.professionalId) throw new Error("assinatura_divergente");
      // Se houve quitação local durante as consultas, não apagar a recorrência.
      const stillOverdue = await prisma.billingSubscription.count({ where: {
        professionalId: billing.professionalId, state: "READY", cancellationState: "PROCESSING",
        latestPaymentId: billing.latestPaymentId, activePaymentId: null, overdueSince: billing.overdueSince,
        professional: { status: "inadimplente" },
      } });
      if (!stillOverdue) throw new Error("estado_alterado");
      const result = await asaasFetch<{ id?: string; deleted?: boolean }>(
        `/subscriptions/${encodeURIComponent(billing.subscriptionId!)}`, { method: "DELETE" });
      if (result.deleted !== true || (result.id && result.id !== billing.subscriptionId)) throw new Error("cancelamento_ambiguo");
      await prisma.billingSubscription.updateMany({ where: { professionalId: billing.professionalId, state: "READY", cancellationState: "PROCESSING" }, data: { cancellationState: "SUBMITTED" } });
      // A cidade só é liberada pelo webhook SUBSCRIPTION_DELETED autenticado.
    } catch {
      await prisma.billingSubscription.updateMany({ where: { professionalId: billing.professionalId, state: "READY", cancellationState: "PROCESSING" }, data: { cancellationState: "REVIEW" } });
    }
  }
  return { evaluated };
}

export interface ResultadoCobranca {
  ok: boolean;
  link?: string;
  motivo?: string;
  subscriptionId?: string;
}

async function linkDaAssinatura(subscriptionId: string): Promise<ResultadoCobranca> {
  try {
    const payments = await asaasFetch<{ data?: { invoiceUrl?: string }[] }>(
      `/subscriptions/${encodeURIComponent(subscriptionId)}/payments`, { method: "GET" },
    );
    const link = payments.data?.[0]?.invoiceUrl;
    return link ? { ok: true, link, subscriptionId } : { ok: false, motivo: "sem_link", subscriptionId };
  } catch {
    return { ok: false, motivo: "consulta_pagamento_falhou", subscriptionId };
  }
}

/**
 * Uma única tentativa durável por profissional, inclusive entre processos/restarts.
 * Timeout após POST é resultado ambíguo: REVIEW bloqueia novo POST, sem retry cego.
 * Recuperar CREATING/REVIEW e cancelar/reativar exige reconciliação administrativa.
 */
export async function gerarCobrancaTerritorio(opts: {
  professionalId: string; nome: string; whatsapp: string; cidadeLabel: string; cpf?: string;
}): Promise<ResultadoCobranca> {
  // Trava do modelo antigo: sem OFERTA_VAGA_CIDADE_ENABLED nenhuma cobrança de "vaga da cidade" é criada.
  // Assinaturas já existentes continuam honradas (webhook/cancelamento não passam por aqui).
  if (!ofertaVagaCidadeHabilitada()) return { ok: false, motivo: "oferta_vaga_desabilitada" };
  if (!cobrancaAutomaticaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada" };
  if (!opts.cpf) return { ok: false, motivo: "cpf_ausente" };
  const professional = await prisma.professional.findUniqueOrThrow({ where: { id: opts.professionalId } });
  if (!professional.verifiedAt) return { ok: false, motivo: "telefone_nao_confirmado" };
  const territory = await prisma.territory.findUnique({ where: { slug: professional.territorySlug } });
  if (!territory?.assinaturaAtiva) return { ok: false, motivo: "territorio_indisponivel" };
  // Defesa em profundidade do portão de demanda. Só reserva viva da mesma cidade continua recebendo o link.
  const reservaExistente = await prisma.billingSubscription.findUnique({ where: { professionalId: opts.professionalId } });
  if (!reservaDispensaPortao(reservaExistente, professional.territorySlug) && !(await avaliarDemandaCidade(prisma, professional.territorySlug)).liberada) {
    return { ok: false, motivo: "demanda_insuficiente" };
  }
  const environment = process.env.ASAAS_ENV!;
  try {
    // COMMIT antes de chamadas externas. A chave única é o mutex durável.
    await prisma.$transaction(async tx => {
      await tx.billingSubscription.create({ data: {
        professionalId: opts.professionalId, territorySlug: professional.territorySlug, environment,
      } });
      // A vaga e a tentativa financeira são reservadas atomicamente antes de qualquer POST.
      await tx.territorySeat.create({ data: { territorySlug: professional.territorySlug, professionalId: professional.id } });
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const existing = await prisma.billingSubscription.findUnique({ where: { professionalId: opts.professionalId } });
    if (!existing) return { ok: false, motivo: "territorio_indisponivel" };
    if (existing.environment !== environment || existing.territorySlug !== professional.territorySlug) {
      return { ok: false, motivo: "assinatura_requer_revisao" };
    }
    const pedidoVencido = existing.cancellationState === "REQUESTED" && existing.cancellationRequestedAt &&
      Date.now() - existing.cancellationRequestedAt.getTime() > 30 * 60_000;
    if (existing.state === "READY" && (!existing.cancellationState || pedidoVencido) && existing.subscriptionId) return linkDaAssinatura(existing.subscriptionId);
    return { ok: false, motivo: "assinatura_requer_revisao" };
  }

  const where = { professionalId: opts.professionalId };
  try {
    const existing = await asaasFetch<{ data?: { id: string }[]; hasMore?: boolean }>(
      `/customers?externalReference=${encodeURIComponent(opts.professionalId)}`, { method: "GET" },
    );
    if (!Array.isArray(existing.data) || existing.data.length > 1 || existing.hasMore) throw new Error("cliente_ambiguo");
    let customerId = existing.data[0]?.id;
    if (!customerId) {
      let customer: { id?: string };
      try {
        customer = await asaasFetch<{ id?: string }>("/customers", { method: "POST", body: JSON.stringify({
          name: opts.nome, mobilePhone: opts.whatsapp, cpfCnpj: opts.cpf,
          externalReference: opts.professionalId, notificationDisabled: !notificacoesAsaasHabilitadas(),
        }) });
      } catch (error) {
        // 400 na criação do cliente é recusa determinística dos dados (CPF/CNPJ ou telefone):
        // nada foi criado no provedor e nenhuma assinatura foi emitida. Desfazer a reserva
        // local para a pessoa poder corrigir o dado, em vez de travar a cidade em REVIEW.
        if (error instanceof Error && error.message === "asaas_http_400") {
          await prisma.$transaction(async tx => {
            const removed = await tx.billingSubscription.deleteMany({ where: { ...where, state: "CREATING", customerId: null, subscriptionId: null } });
            if (!removed.count) throw new Error("reserva_alterada");
            await tx.territorySeat.deleteMany({ where: { professionalId: opts.professionalId, territorySlug: professional.territorySlug } });
            await tx.professional.update({ where: { id: opts.professionalId }, data: { cpf: null } });
          });
          return { ok: false, motivo: "dados_recusados" };
        }
        throw error;
      }
      if (!customer.id) throw new Error("cliente_sem_id");
      customerId = customer.id;
    }
    await prisma.billingSubscription.update({ where, data: { customerId } });

    // Detectar assinaturas anteriores ao ledger antes de emitir qualquer nova.
    const previous = await asaasFetch<{ data?: { id: string }[]; hasMore?: boolean }>(
      `/subscriptions?customer=${encodeURIComponent(customerId)}`, { method: "GET" },
    );
    if (!Array.isArray(previous.data) || previous.hasMore || previous.data.length) {
      throw new Error("assinatura_legada_requer_reconciliacao");
    }
    const subscription = await asaasFetch<{ id?: string }>("/subscriptions", { method: "POST", body: JSON.stringify({
      customer: customerId, billingType: "UNDEFINED", value: valorAssinatura(),
      nextDueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10), cycle: "MONTHLY",
      description: `PedreirosBR — território ${opts.cidadeLabel}`, externalReference: opts.professionalId,
    }) });
    const subscriptionId = subscription.id;
    if (!subscriptionId) throw new Error("assinatura_sem_id");
    await prisma.billingSubscription.update({ where, data: { subscriptionId, state: "READY" } });
    return linkDaAssinatura(subscriptionId);
  } catch {
    // Mesmo um timeout pode ter criado a assinatura no Asaas. Jamais repetir o POST.
    await prisma.billingSubscription.update({ where, data: { state: "REVIEW" } });
    console.warn("[asaas] tentativa requer reconciliacao; nova emissao bloqueada");
    return { ok: false, motivo: "assinatura_requer_revisao" };
  }
}

/**
 * Chamada somente pelo remetente autenticado no webhook Meta; nunca por ID público.
 * Cancela em um passo: o comando do titular já encerra a recorrência. Idempotente:
 * o estado é gravado (PROCESSING) antes do DELETE, sob FOR UPDATE, e um segundo
 * pedido recebe a mensagem de conferência sem nova chamada ao processador.
 */
export async function cancelarAssinatura(professionalId: string): Promise<string> {
  const pending = "Seu pedido de cancelamento foi registrado e está em conferência. Não é necessário repetir. Avisaremos quando estiver confirmado; esta mensagem ainda não confirma o encerramento.";
  if (!asaasConfigurado()) return "Não foi possível conferir sua assinatura. Solicite o cancelamento em contato@jeafex.com.br.";
  const claimed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "professionalId" FROM "BillingSubscription" WHERE "professionalId" = ${professionalId} FOR UPDATE`;
    const billing = await tx.billingSubscription.findUnique({ where: { professionalId }, include: { professional: true } });
    if (!billing?.professional.verifiedAt || billing.environment !== process.env.ASAAS_ENV ||
        billing.territorySlug !== billing.professional.territorySlug) return { message: "Não foi possível conferir sua assinatura. Solicite atendimento em contato@jeafex.com.br." };
    if (billing.state === "CANCELLED") return { message: "Sua assinatura já está cancelada. Nenhum novo cancelamento ou estorno foi realizado." };
    // Intenção ainda não emitida (ASSINAR/CONFIRMAR sem CPF): encerra a intenção agora — um CPF
    // enviado depois NÃO emitirá nada (não há marcador). Nada foi cobrado.
    if (["AGUARDANDO_CONFIRMACAO", "AGUARDANDO_CPF"].includes(billing.state) && !billing.subscriptionId) {
      await tx.billingSubscription.delete({ where: { professionalId } });
      return { message: "Pronto: cancelamos sua intenção de assinatura antes de qualquer cobrança. Nada foi cobrado. Se quiser assinar depois, envie ASSINAR." };
    }
    // Emissão em curso (EMITINDO): registra o pedido; a conclusão da emissão honra o cancelamento (B4).
    // REQUESTED é legado do antigo fluxo em dois passos: um novo comando conclui o cancelamento.
    if (billing.state !== "READY" || !billing.subscriptionId || !billing.customerId ||
        (billing.cancellationState && billing.cancellationState !== "REQUESTED")) {
      // Não dá para concluir agora (emissão ou cancelamento em conferência): o pedido do
      // titular fica registrado para o operador (aparece em /api/internal/operations).
      if (!billing.cancellationRequestedAt) {
        await tx.billingSubscription.update({ where: { professionalId }, data: { cancellationRequestedAt: new Date() } });
      }
      return { message: pending };
    }
    const pagou = ["assinante", "inadimplente"].includes(billing.professional.status) ||
      await tx.billingPayment.count({ where: { professionalId, state: "PAID" } }) > 0;
    const cidade = getCidade(billing.territorySlug);
    // Persistir ANTES de DELETE. Falha ambígua/restart nunca deve repetir a operação.
    await tx.billingSubscription.update({ where: { professionalId }, data: {
      cancellationState: "PROCESSING", cancellationRequestedAt: new Date(),
    } });
    return { billing, oQue: pagou ? "assinatura" : "reserva", cidade: cidade ? `${cidade.nome}/${cidade.uf}` : billing.territorySlug };
  });
  if (claimed.message) return claimed.message;
  const billing = claimed.billing!;
  try {
    const remote = await asaasFetch<{ id?: string; customer?: string; externalReference?: string }>(
      `/subscriptions/${encodeURIComponent(billing.subscriptionId!)}`, { method: "GET" },
    );
    if (remote.id !== billing.subscriptionId || remote.customer !== billing.customerId || remote.externalReference !== professionalId) {
      throw new Error("cancelamento_vinculo_divergente");
    }
    const result = await asaasFetch<{ deleted?: boolean; id?: string }>(
      `/subscriptions/${encodeURIComponent(billing.subscriptionId!)}`, { method: "DELETE" },
    );
    if (result.deleted !== true || (result.id && result.id !== billing.subscriptionId)) throw new Error("cancelamento_ambiguo");
    // O webhook pode confirmar antes do retorno do DELETE. Não regredir CONFIRMED.
    await prisma.billingSubscription.updateMany({ where: { professionalId, cancellationState: "PROCESSING", state: "READY" }, data: { cancellationState: "SUBMITTED" } });
    return `Pronto: cancelamos sua ${claimed.oQue} de ${claimed.cidade} no PedreirosBR. A recorrência foi encerrada no processador de pagamentos e não haverá novas cobranças dela. ` +
      "Se houver fatura em aberto, ela não deve ser paga; em caso de dúvida, confirme com o PedreirosBR em contato@jeafex.com.br. " +
      "A confirmação final chega por aqui em seguida. O cancelamento não realiza estorno automático de pagamentos já feitos.";
  } catch {
    await prisma.billingSubscription.updateMany({ where: { professionalId, cancellationState: "PROCESSING", state: "READY" }, data: { cancellationState: "REVIEW" } });
    console.warn("[asaas] cancelamento requer reconciliacao; repeticao bloqueada");
    return pending;
  }
}

// ===========================================================================
// Modelo novo (fase 3): assinatura sem vaga/exclusividade e cobrança avulsa Pix
// por cliente. Reaproveitam asaasFetch, a conta/chaves existentes e o padrão
// durável (registro ANTES do POST; nunca repetir POST financeiro às cegas).
// ===========================================================================

/** GET cliente por externalReference=professionalId; cria se não existir. Guarda contra duplicidade. */
async function obterOuCriarCustomerAsaas(opts: { professionalId: string; nome: string; whatsapp: string; cpf: string }): Promise<string> {
  const existing = await asaasFetch<{ data?: { id: string }[]; hasMore?: boolean }>(
    `/customers?externalReference=${encodeURIComponent(opts.professionalId)}`, { method: "GET" },
  );
  if (!Array.isArray(existing.data) || existing.data.length > 1 || existing.hasMore) throw new Error("cliente_ambiguo");
  const found = existing.data[0]?.id;
  if (found) return found;
  const customer = await asaasFetch<{ id?: string }>("/customers", { method: "POST", body: JSON.stringify({
    name: opts.nome, mobilePhone: opts.whatsapp, cpfCnpj: opts.cpf,
    externalReference: opts.professionalId, notificationDisabled: !notificacoesAsaasHabilitadas(),
  }) });
  if (!customer.id) throw new Error("cliente_sem_id");
  return customer.id;
}

export interface ResultadoCobrancaCliente {
  ok: boolean;
  link?: string;
  motivo?: string;
  leadDeliveryId?: string;
}

/** Link (invoiceUrl / Pix) de uma cobrança avulsa já emitida. */
async function linkDaCobrancaAvulsa(paymentId: string, leadDeliveryId: string): Promise<ResultadoCobrancaCliente> {
  try {
    const pay = await asaasFetch<{ invoiceUrl?: string }>(`/payments/${encodeURIComponent(paymentId)}`, { method: "GET" });
    return pay.invoiceUrl ? { ok: true, link: pay.invoiceUrl, leadDeliveryId } : { ok: false, motivo: "sem_link", leadDeliveryId };
  } catch {
    return { ok: false, motivo: "consulta_pagamento_falhou", leadDeliveryId };
  }
}

/**
 * Cobrança avulsa Pix de UM contato de cliente (modelo novo). Só depois de o profissional
 * responder QUERO ESTE a uma oferta paga. O registro durável (LeadDelivery.cobrancaEstado=CRIANDO)
 * é gravado ANTES do POST; um timeout/ambiguidade vira REVIEW e bloqueia novo POST. Idempotente:
 * repetir QUERO ESTE não cria uma segunda cobrança — devolve o link da existente.
 */
export async function gerarCobrancaCliente(leadDeliveryId: string): Promise<ResultadoCobrancaCliente> {
  if (!cobrancaAutomaticaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada", leadDeliveryId };
  const d = await prisma.leadDelivery.findUnique({ where: { id: leadDeliveryId }, include: { professional: true, lead: true } });
  if (!d || d.tipo !== "PAGO") return { ok: false, motivo: "oferta_invalida", leadDeliveryId };
  if (d.cobrancaEstado === "EMITIDA" && d.paymentId) return linkDaCobrancaAvulsa(d.paymentId, leadDeliveryId);
  if (d.cobrancaEstado === "REVIEW") return { ok: false, motivo: "cobranca_requer_revisao", leadDeliveryId };
  // Garantia do dono: nunca cobrar enquanto restarem clientes grátis (a cota pode ter voltado, ex.:
  // callback failed de uma entrega grátis depois de a oferta paga sair). Reconta NA EMISSÃO.
  if (await gratisConfirmados(d.professionalId) < pedidosGratisLimite()) return { ok: false, motivo: "ainda_tem_gratis", leadDeliveryId };
  // Garantia do dono (fase 12): nunca cobrar enquanto houver CRÉDITO extra. Uma indicação/ajuste/crédito 72 h
  // concedido entre a oferta e o QUERO ESTE (ou enquanto aguarda o CPF) torna o contato gratuito via crédito.
  // Reconta NA EMISSÃO: o chamador cancela a oferta e redistribui (o pedido chega como CREDITO, sem cobrança).
  if (await saldoCreditos(prisma, d.professionalId) > 0) return { ok: false, motivo: "tem_credito", leadDeliveryId };
  const prof = d.professional;
  if (!prof.verifiedAt) return { ok: false, motivo: "telefone_nao_confirmado", leadDeliveryId };
  if (!prof.cpf) return { ok: false, motivo: "cpf_ausente", leadDeliveryId };
  // O pedido pode ter vencido (7 dias), perdido o consentimento, sido revogado ou anonimizado enquanto
  // esperava. Trava única de repasse (fase 6): não emite a cobrança se o pedido não puder mais ser repassado.
  if (!d.lead || !podeRepassar(d.lead)) {
    return { ok: false, motivo: "pedido_expirado", leadDeliveryId };
  }
  // Cobra o preço PERSISTIDO na oferta (o que o profissional viu), não o do ambiente agora.
  const valorCentavos = d.valorCentavos ?? precoPorClienteCentavos();
  // Reserva durável ANTES do POST: só sai de OFERECIDO/AGUARDANDO_PAGAMENTO sem cobrança emitida.
  const claimed = await prisma.leadDelivery.updateMany({
    where: { id: leadDeliveryId, estado: { in: ["OFERECIDO", "AGUARDANDO_PAGAMENTO"] },
      OR: [{ cobrancaEstado: null }, { cobrancaEstado: "AGUARDANDO_CPF" }], paymentId: null },
    // Grava o ambiente Asaas junto: o webhook exige igualdade antes de liberar o telefone.
    data: { estado: "AGUARDANDO_PAGAMENTO", cobrancaEstado: "CRIANDO", valorCentavos, environment: process.env.ASAAS_ENV },
  });
  if (!claimed.count) {
    const again = await prisma.leadDelivery.findUnique({ where: { id: leadDeliveryId } });
    if (again?.cobrancaEstado === "EMITIDA" && again.paymentId) return linkDaCobrancaAvulsa(again.paymentId, leadDeliveryId);
    return { ok: false, motivo: "cobranca_requer_revisao", leadDeliveryId };
  }
  try {
    const customerId = d.customerId ?? await obterOuCriarCustomerAsaas({ professionalId: prof.id, nome: prof.nome, whatsapp: prof.whatsapp, cpf: prof.cpf });
    if (!d.customerId) await prisma.leadDelivery.update({ where: { id: leadDeliveryId }, data: { customerId } });
    // Disjuntor (fase 6): se a cobrança foi pausada entre o gate inicial e agora (ex.: durante a criação do
    // cliente), NÃO emite o Pix. Libera a reserva (volta a OFERECIDO) e não dispara o POST de pagamento.
    if (disjuntorPausado()) {
      await prisma.leadDelivery.updateMany({ where: { id: leadDeliveryId, cobrancaEstado: "CRIANDO", paymentId: null }, data: { estado: "OFERECIDO", cobrancaEstado: null } });
      return { ok: false, motivo: "cobranca_desabilitada", leadDeliveryId };
    }
    const payment = await asaasFetch<{ id?: string; invoiceUrl?: string }>("/payments", { method: "POST", body: JSON.stringify({
      customer: customerId, billingType: "PIX", value: valorCentavos / 100,
      dueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      description: "PedreirosBR — contato de cliente", externalReference: leadDeliveryId,
    }) });
    if (!payment.id) throw new Error("cobranca_sem_id");
    // ofertaEnviadaEm reinicia o relógio de 24 h para o pagamento (separado do prazo da oferta).
    await prisma.leadDelivery.update({ where: { id: leadDeliveryId }, data: { paymentId: payment.id, cobrancaEstado: "EMITIDA", ofertaEnviadaEm: new Date() } });
    return payment.invoiceUrl ? { ok: true, link: payment.invoiceUrl, leadDeliveryId } : linkDaCobrancaAvulsa(payment.id, leadDeliveryId);
  } catch {
    // Mesmo um timeout pode ter criado a cobrança no Asaas. Jamais repetir o POST.
    await prisma.leadDelivery.update({ where: { id: leadDeliveryId }, data: { cobrancaEstado: "REVIEW" } });
    console.warn("[asaas] cobrança avulsa requer reconciliacao; nova emissao bloqueada");
    return { ok: false, motivo: "cobranca_requer_revisao", leadDeliveryId };
  }
}

/**
 * Cancela (DELETE) a cobrança avulsa Pix de uma oferta que não foi paga no prazo, foi recusada,
 * ou cujo pedido venceu. Idempotente: só chama o Asaas quando há paymentId emitido. Devolve true
 * quando é seguro liberar a oferta ao próximo apto; false quando exige revisão humana.
 */
export async function cancelarCobrancaCliente(leadDeliveryId: string): Promise<boolean> {
  const d = await prisma.leadDelivery.findUnique({ where: { id: leadDeliveryId } });
  if (!d) return false;
  if (!d.paymentId) return true; // nada emitido: seguro liberar sem chamar o provedor
  // Há cobrança emitida mas o Asaas não está configurado: NÃO dá para cancelar — não finja sucesso.
  if (!asaasConfigurado()) { console.warn("[asaas] cobrança avulsa com paymentId e Asaas não configurado"); return false; }
  try {
    const result = await asaasFetch<{ deleted?: boolean; id?: string }>(
      `/payments/${encodeURIComponent(d.paymentId)}`, { method: "DELETE" });
    if (result.deleted !== true || (result.id && result.id !== d.paymentId)) throw new Error("cancelamento_ambiguo");
    return true;
  } catch {
    await prisma.leadDelivery.update({ where: { id: leadDeliveryId }, data: { cobrancaEstado: "REVIEW" } }).catch(() => {});
    console.warn("[asaas] cancelamento de cobrança avulsa requer reconciliacao");
    return false;
  }
}

// ===========================================================================
// Extras pagos do profissional (fase 19): destaque, prioridade e selo. Cobrança avulsa Pix pelo MESMO
// cliente Asaas (externalReference=professionalId) e padrão durável de gerarCobrancaCliente, mas com
// externalReference "extra:<ExtraCompra.id>" e sem liberar telefone de cliente. NÃO é cobrança por contato.
// ===========================================================================

/** Descrição da cobrança do extra para o Asaas (sem segredo, texto de catálogo). */
function descricaoCobrancaExtra(tipo: string): string {
  if (tipo === "DESTAQUE") return "PedreirosBR — Destaque na cidade";
  if (tipo === "PRIORIDADE") return "PedreirosBR — Prioridade no raio";
  if (tipo === "SELO") return "PedreirosBR — Selo Identidade conferida";
  return "PedreirosBR — extra";
}

export interface ResultadoCobrancaExtra {
  ok: boolean;
  link?: string;
  motivo?: string;
  extraId?: string;
}

/** Link (invoiceUrl / Pix) de uma cobrança de extra já emitida. */
async function linkDaCobrancaExtra(paymentId: string, extraId: string): Promise<ResultadoCobrancaExtra> {
  try {
    const pay = await asaasFetch<{ invoiceUrl?: string }>(`/payments/${encodeURIComponent(paymentId)}`, { method: "GET" });
    return pay.invoiceUrl ? { ok: true, link: pay.invoiceUrl, extraId } : { ok: false, motivo: "sem_link", extraId };
  } catch {
    return { ok: false, motivo: "consulta_pagamento_falhou", extraId };
  }
}

/**
 * Cobrança avulsa Pix de UM extra do profissional (fase 19). Registro durável ANTES do POST (estado
 * AGUARDANDO_CPF → EMITINDO → AGUARDANDO_PAGAMENTO; REVIEW em timeout/ambiguidade, bloqueando novo POST).
 * Idempotente: um extra já emitido devolve o link existente. Vencimento/expiração em 24 h (cancelado no job).
 */
export async function gerarCobrancaExtra(extraId: string): Promise<ResultadoCobrancaExtra> {
  if (!cobrancaAutomaticaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada", extraId };
  // Flag dos extras (fase 19): sem import de extras.ts (evita ciclo) — lê o env com o mesmo padrão on/off.
  if (["off", "false", "0"].includes((process.env.EXTRAS_PROFISSIONAL ?? "on").trim().toLowerCase())) return { ok: false, motivo: "cobranca_desabilitada", extraId };
  const e = await prisma.extraCompra.findUnique({ where: { id: extraId }, include: { professional: true } });
  if (!e) return { ok: false, motivo: "extra_invalido", extraId };
  if (e.estado === "AGUARDANDO_PAGAMENTO" && e.paymentId) return linkDaCobrancaExtra(e.paymentId, extraId);
  // EMITINDO (POST em curso/incerto) ou REVIEW: nunca repetir o POST às cegas — exige conciliação.
  if (e.estado === "EMITINDO" || e.estado === "REVIEW") return { ok: false, motivo: "cobranca_requer_revisao", extraId };
  if (e.estado !== "AGUARDANDO_CPF") return { ok: false, motivo: "estado_invalido", extraId };
  const prof = e.professional;
  if (!prof.verifiedAt) return { ok: false, motivo: "telefone_nao_confirmado", extraId };
  if (!prof.cpf) return { ok: false, motivo: "cpf_ausente", extraId };
  // Reserva durável ANTES do POST: UMA única transição AGUARDANDO_CPF → EMITINDO. Uma segunda chamada
  // concorrente não casa (estado já EMITINDO) e NÃO dispara um segundo POST (evita Pix duplicado).
  const claimed = await prisma.extraCompra.updateMany({
    where: { id: extraId, estado: "AGUARDANDO_CPF", paymentId: null },
    data: { estado: "EMITINDO", environment: process.env.ASAAS_ENV },
  });
  if (!claimed.count) {
    const again = await prisma.extraCompra.findUnique({ where: { id: extraId } });
    if (again?.estado === "AGUARDANDO_PAGAMENTO" && again.paymentId) return linkDaCobrancaExtra(again.paymentId, extraId);
    return { ok: false, motivo: "cobranca_requer_revisao", extraId };
  }
  try {
    const customerId = e.customerId ?? await obterOuCriarCustomerAsaas({ professionalId: prof.id, nome: prof.nome, whatsapp: prof.whatsapp, cpf: prof.cpf });
    if (!e.customerId) await prisma.extraCompra.update({ where: { id: extraId }, data: { customerId } });
    // Disjuntor: pausa entre o gate e agora não emite o Pix. Volta para AGUARDANDO_CPF (sem cobrança criada).
    if (disjuntorPausado()) {
      await prisma.extraCompra.updateMany({ where: { id: extraId, estado: "EMITINDO", paymentId: null }, data: { estado: "AGUARDANDO_CPF" } });
      return { ok: false, motivo: "cobranca_desabilitada", extraId };
    }
    const payment = await asaasFetch<{ id?: string; invoiceUrl?: string }>("/payments", { method: "POST", body: JSON.stringify({
      customer: customerId, billingType: "PIX", value: e.valorCentavos / 100,
      dueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      description: descricaoCobrancaExtra(e.tipo), externalReference: `extra:${extraId}`,
    }) });
    if (!payment.id) throw new Error("cobranca_sem_id");
    await prisma.extraCompra.update({ where: { id: extraId }, data: {
      paymentId: payment.id, estado: "AGUARDANDO_PAGAMENTO", link: payment.invoiceUrl ?? null, emitidoEm: new Date(),
    } });
    return payment.invoiceUrl ? { ok: true, link: payment.invoiceUrl, extraId } : linkDaCobrancaExtra(payment.id, extraId);
  } catch {
    await prisma.extraCompra.update({ where: { id: extraId }, data: { estado: "REVIEW" } }).catch(() => {});
    console.warn("[asaas] cobrança de extra requer reconciliacao; nova emissao bloqueada");
    return { ok: false, motivo: "cobranca_requer_revisao", extraId };
  }
}

/**
 * Cancela (DELETE) a cobrança Pix de um extra não paga no prazo. Idempotente: só chama o Asaas quando há
 * paymentId. Devolve true quando é seguro expirar/cancelar o extra; false quando exige revisão humana.
 */
export async function cancelarCobrancaExtra(extraId: string): Promise<boolean> {
  const e = await prisma.extraCompra.findUnique({ where: { id: extraId } });
  if (!e) return false;
  if (!e.paymentId) return true; // nada emitido: seguro cancelar sem chamar o provedor
  if (!asaasConfigurado()) { console.warn("[asaas] cobrança de extra com paymentId e Asaas não configurado"); return false; }
  try {
    const result = await asaasFetch<{ deleted?: boolean; id?: string }>(`/payments/${encodeURIComponent(e.paymentId)}`, { method: "DELETE" });
    if (result.deleted !== true || (result.id && result.id !== e.paymentId)) throw new Error("cancelamento_ambiguo");
    return true;
  } catch {
    // Só marca REVIEW se a compra AINDA está aguardando pagamento: se o webhook ativou (ATIVO) entre a
    // seleção e o DELETE, NÃO sobrescreve o benefício já pago. Conciliação humana resolve o resto.
    await prisma.extraCompra.updateMany({ where: { id: extraId, estado: "AGUARDANDO_PAGAMENTO" }, data: { estado: "REVIEW" } }).catch(() => {});
    console.warn("[asaas] cancelamento de cobrança de extra requer reconciliacao");
    return false;
  }
}

/**
 * Assinatura mensal do modelo novo: recebe todos os contatos sem pagar por cliente. SEM assento/
 * exclusividade por cidade e sem a demanda mínima. Reaproveita o registro durável BillingSubscription
 * e a emissão da recorrência (mesma máquina de webhook/cancelamento/inadimplência), apenas sem seat.
 * Idempotente e durável no mesmo padrão de gerarCobrancaTerritorio.
 */
/** Grátis confirmados (entregues) do profissional — base do portão da assinatura. */
async function gratisConfirmados(professionalId: string): Promise<number> {
  return prisma.leadDelivery.count({ where: { professionalId, tipo: "GRATIS", estado: "ENTREGUE" } });
}

/**
 * Passo 1 do ASSINAR: prepara a intenção de assinatura (NÃO emite, NÃO cobra). Decisão do dono: só
 * depois de esgotar os clientes grátis. Grava o marcador AGUARDANDO_CONFIRMACAO com o valor mensal
 * vigente (persistido), para o profissional confirmar com CONFIRMAR ASSINATURA antes de qualquer POST.
 */
export async function prepararAssinaturaPedreiro(professionalId: string): Promise<ResultadoCobranca & { valorCentavos?: number }> {
  if (!cobrancaAutomaticaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada" };
  const professional = await prisma.professional.findUniqueOrThrow({ where: { id: professionalId } });
  if (!professional.verifiedAt) return { ok: false, motivo: "telefone_nao_confirmado" };
  const existing = await prisma.billingSubscription.findUnique({ where: { professionalId } });
  if (existing) {
    if (existing.environment !== process.env.ASAAS_ENV) return { ok: false, motivo: "assinatura_requer_revisao" };
    if (existing.state === "READY" && !existing.cancellationState && existing.subscriptionId) return { ok: false, motivo: "ja_assinante" };
    if (["AGUARDANDO_CONFIRMACAO", "AGUARDANDO_CPF"].includes(existing.state)) return { ok: true, valorCentavos: existing.valorCentavos ?? assinaturaValorCentavos() };
    if (existing.state === "EMITINDO") return { ok: false, motivo: "assinatura_em_andamento", valorCentavos: existing.valorCentavos ?? undefined };
    return { ok: false, motivo: "assinatura_requer_revisao" };
  }
  // Portão dos grátis: só confirmados contam (reserva em andamento também segura a cobrança).
  if (await gratisConfirmados(professionalId) < pedidosGratisLimite()) return { ok: false, motivo: "ainda_tem_gratis" };
  const valorCentavos = assinaturaValorCentavos();
  try {
    await prisma.billingSubscription.create({ data: {
      professionalId, territorySlug: professional.territorySlug, environment: process.env.ASAAS_ENV!,
      state: "AGUARDANDO_CONFIRMACAO", valorCentavos,
    } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    return { ok: true, valorCentavos }; // corrida: alguém criou o marcador; segue valendo
  }
  return { ok: true, valorCentavos };
}

/**
 * Passo 2 do ASSINAR: emite a recorrência no Asaas APÓS a confirmação explícita (CONFIRMAR ASSINATURA)
 * e com o CPF. Serializado por profissional (FOR UPDATE); só UMA execução transiciona para EMITINDO.
 * Preserva o valor ACEITO (marcador). Se um cancelamento foi registrado enquanto emitia (B4), honra-o
 * ao concluir (cancela a recorrência recém-criada). Idempotente e durável.
 */
export async function emitirAssinaturaPedreiro(opts: { professionalId: string; cpf?: string }): Promise<ResultadoCobranca> {
  if (!cobrancaAutomaticaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada" };
  const professional = await prisma.professional.findUniqueOrThrow({ where: { id: opts.professionalId } });
  if (!professional.verifiedAt) return { ok: false, motivo: "telefone_nao_confirmado" };
  // Garantia do dono: reconta a cota NA EMISSÃO (pode ter voltado entre ASSINAR e a confirmação/CPF).
  if (await gratisConfirmados(opts.professionalId) < pedidosGratisLimite()) return { ok: false, motivo: "ainda_tem_gratis" };
  const cpf = opts.cpf ?? professional.cpf ?? undefined;
  const environment = process.env.ASAAS_ENV!;
  const where = { professionalId: opts.professionalId };

  // Só confirma a emissão a partir de uma intenção confirmada (AGUARDANDO_CONFIRMACAO/AGUARDANDO_CPF).
  const decisao = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "professionalId" FROM "BillingSubscription" WHERE "professionalId" = ${opts.professionalId} FOR UPDATE`;
    const existing = await tx.billingSubscription.findUnique({ where });
    if (!existing || existing.environment !== environment) return "SEM_INTENCAO" as const;
    if (existing.state === "READY" && !existing.cancellationState && existing.subscriptionId) return { link: existing.subscriptionId };
    if (["AGUARDANDO_CONFIRMACAO", "AGUARDANDO_CPF"].includes(existing.state)) {
      if (!cpf) { if (existing.state !== "AGUARDANDO_CPF") await tx.billingSubscription.update({ where, data: { state: "AGUARDANDO_CPF" } }); return "PEDIR_CPF" as const; }
      await tx.billingSubscription.update({ where, data: { state: "EMITINDO" } });
      return "EMITIR" as const;
    }
    if (existing.state === "EMITINDO") return "EM_ANDAMENTO" as const;
    return "REVISAO" as const;
  });
  if (decisao === "SEM_INTENCAO") return { ok: false, motivo: "sem_intencao" };
  if (decisao === "PEDIR_CPF") return { ok: false, motivo: "cpf_ausente" };
  if (decisao === "EM_ANDAMENTO") return { ok: false, motivo: "assinatura_em_andamento" };
  if (decisao === "REVISAO") return { ok: false, motivo: "assinatura_requer_revisao" };
  if (typeof decisao === "object") return linkDaAssinatura(decisao.link);

  try {
    const customerId = await obterOuCriarCustomerAsaas({ professionalId: opts.professionalId, nome: professional.nome, whatsapp: professional.whatsapp, cpf: cpf! });
    await prisma.billingSubscription.update({ where, data: { customerId } });
    const reserva = await prisma.billingSubscription.findUnique({ where });
    const valorMensal = (reserva?.valorCentavos ?? assinaturaValorCentavos()) / 100; // valor ACEITO, não o do ambiente
    const previous = await asaasFetch<{ data?: { id: string }[]; hasMore?: boolean }>(
      `/subscriptions?customer=${encodeURIComponent(customerId)}`, { method: "GET" },
    );
    if (!Array.isArray(previous.data) || previous.hasMore || previous.data.length) throw new Error("assinatura_legada_requer_reconciliacao");
    // Disjuntor (fase 6): pausa entre o gate inicial e agora não deixa emitir recorrência nova. Volta a
    // intenção para AGUARDANDO_CONFIRMACAO (sem assinatura criada) e não dispara o POST.
    if (disjuntorPausado()) {
      await prisma.billingSubscription.updateMany({ where: { ...where, state: "EMITINDO", subscriptionId: null }, data: { state: "AGUARDANDO_CONFIRMACAO" } });
      return { ok: false, motivo: "cobranca_desabilitada" };
    }
    const subscription = await asaasFetch<{ id?: string }>("/subscriptions", { method: "POST", body: JSON.stringify({
      customer: customerId, billingType: "UNDEFINED", value: valorMensal,
      nextDueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10), cycle: "MONTHLY",
      description: "PedreirosBR — assinatura mensal", externalReference: opts.professionalId,
    }) });
    const subscriptionId = subscription.id;
    if (!subscriptionId) throw new Error("assinatura_sem_id");
    await prisma.billingSubscription.update({ where, data: { subscriptionId, state: "READY" } });
    // B4: cancelamento pedido enquanto emitia → honrar agora (cancela a recorrência recém-criada).
    const atual = await prisma.billingSubscription.findUnique({ where });
    if (atual?.cancellationRequestedAt) {
      const r = await asaasFetch<{ deleted?: boolean; id?: string }>(`/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "DELETE" }).catch(() => null);
      if (r?.deleted) {
        await prisma.billingSubscription.updateMany({ where: { ...where, state: "READY" }, data: { state: "CANCELLED", cancellationState: "SUBMITTED" } });
        return { ok: false, motivo: "cancelada_apos_emissao" };
      }
      await prisma.billingSubscription.updateMany({ where: { ...where }, data: { cancellationState: "REVIEW" } });
    }
    return linkDaAssinatura(subscriptionId);
  } catch (error) {
    if (error instanceof Error && error.message === "asaas_http_400") {
      const removed = await prisma.billingSubscription.deleteMany({ where: { ...where, state: "EMITINDO", subscriptionId: null } });
      if (removed.count) {
        await prisma.professional.update({ where: { id: opts.professionalId }, data: { cpf: null } }).catch(() => {});
        return { ok: false, motivo: "dados_recusados" };
      }
    }
    await prisma.billingSubscription.updateMany({ where: { ...where, state: "EMITINDO" }, data: { state: "REVIEW" } }).catch(() => {});
    console.warn("[asaas] assinatura requer reconciliacao; nova emissao bloqueada");
    return { ok: false, motivo: "assinatura_requer_revisao" };
  }
}

// ===========================================================================
// Recarga de saldo do anunciante (fase 20): cobrança avulsa Pix pelo MESMO padrão durável das demais
// (registro ANTES do POST; REVISAO em timeout/ambiguidade; jamais repetir o POST). Cliente Asaas próprio
// do anunciante (externalReference = id do anunciante, cpfCnpj = CNPJ). externalReference da cobrança =
// "anuncio:<id da recarga>". NÃO é cobrança por contato nem de profissional; nunca libera telefone.
// ===========================================================================

/** GET cliente do anunciante por externalReference; cria se não existir. Guarda contra duplicidade. */
async function obterOuCriarCustomerAnunciante(opts: { anuncianteId: string; razaoSocial: string; cnpj: string; whatsapp: string }): Promise<string> {
  const existing = await asaasFetch<{ data?: { id: string }[]; hasMore?: boolean }>(
    `/customers?externalReference=${encodeURIComponent(opts.anuncianteId)}`, { method: "GET" },
  );
  if (!Array.isArray(existing.data) || existing.data.length > 1 || existing.hasMore) throw new Error("cliente_ambiguo");
  const found = existing.data[0]?.id;
  if (found) return found;
  const customer = await asaasFetch<{ id?: string }>("/customers", { method: "POST", body: JSON.stringify({
    name: opts.razaoSocial, mobilePhone: opts.whatsapp, cpfCnpj: opts.cnpj,
    externalReference: opts.anuncianteId, notificationDisabled: !notificacoesAsaasHabilitadas(),
  }) });
  if (!customer.id) throw new Error("cliente_sem_id");
  return customer.id;
}

export interface ResultadoRecargaAnuncio {
  ok: boolean;
  link?: string;
  motivo?: string;
  recargaId?: string;
}

/** Link (invoiceUrl / Pix) de uma recarga já emitida. */
async function linkDaRecargaAnuncio(paymentId: string, recargaId: string): Promise<ResultadoRecargaAnuncio> {
  try {
    const pay = await asaasFetch<{ invoiceUrl?: string }>(`/payments/${encodeURIComponent(paymentId)}`, { method: "GET" });
    return pay.invoiceUrl ? { ok: true, link: pay.invoiceUrl, recargaId } : { ok: false, motivo: "sem_link", recargaId };
  } catch {
    return { ok: false, motivo: "consulta_pagamento_falhou", recargaId };
  }
}

/**
 * Emite a cobrança Pix de UMA recarga de anúncio. A recarga já nasce em CRIANDO (criada pelo painel). Esta
 * função transiciona CRIANDO → EMITIDA (com paymentId) ou → REVISAO (timeout/ambiguidade; bloqueia novo
 * POST). Idempotente: uma recarga já EMITIDA devolve o link existente. Respeita as flags e o disjuntor.
 */
export async function gerarRecargaAnuncio(recargaId: string): Promise<ResultadoRecargaAnuncio> {
  if (!adsCobrancaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada", recargaId };
  // Carrega o estado PERSISTIDO do disjuntor (o cache começa despausado após restart): o caminho de dinheiro
  // nunca decide por um cache frio.
  await carregarDisjuntor(prisma);
  if (!cobrancaAutomaticaHabilitada()) return { ok: false, motivo: "cobranca_desabilitada", recargaId };
  const r = await prisma.anuncioRecarga.findUnique({ where: { id: recargaId }, include: { anunciante: true } });
  if (!r) return { ok: false, motivo: "recarga_invalida", recargaId };
  if (r.estado === "EMITIDA" && r.paymentId) return linkDaRecargaAnuncio(r.paymentId, recargaId);
  if (r.estado === "REVISAO" || r.estado === "EMITINDO") return { ok: false, motivo: "recarga_requer_revisao", recargaId };
  if (r.estado !== "CRIANDO") return { ok: false, motivo: "estado_invalido", recargaId };
  if (r.anunciante.status !== "ATIVO") return { ok: false, motivo: "anunciante_inativo", recargaId };
  if (disjuntorPausado()) return { ok: false, motivo: "cobranca_desabilitada", recargaId };
  const customerId = r.anunciante.customerIdAsaas ?? await obterOuCriarCustomerAnunciante({
    anuncianteId: r.anunciante.id, razaoSocial: r.anunciante.razaoSocial, cnpj: r.anunciante.cnpj, whatsapp: r.anunciante.whatsappResponsavel,
  }).catch(() => null);
  if (!customerId) return { ok: false, motivo: "cliente_asaas_falhou", recargaId };
  if (!r.anunciante.customerIdAsaas) await prisma.anunciante.update({ where: { id: r.anunciante.id }, data: { customerIdAsaas: customerId } });
  // Reserva ATÔMICA antes do POST: CRIANDO → EMITINDO. Só UMA execução vence; a outra não dispara POST.
  const claimed = await prisma.anuncioRecarga.updateMany({
    where: { id: recargaId, estado: "CRIANDO", paymentId: null }, data: { estado: "EMITINDO", customerId, environment: process.env.ASAAS_ENV },
  });
  if (!claimed.count) {
    const again = await prisma.anuncioRecarga.findUnique({ where: { id: recargaId } });
    if (again?.estado === "EMITIDA" && again.paymentId) return linkDaRecargaAnuncio(again.paymentId, recargaId);
    return { ok: false, motivo: "recarga_requer_revisao", recargaId };
  }
  // Revalida o disjuntor IMEDIATAMENTE antes do POST (pausa durante a obtenção do cliente): se pausou, libera
  // a reserva (EMITINDO → CRIANDO) e NÃO dispara o POST.
  if (disjuntorPausado()) {
    await prisma.anuncioRecarga.updateMany({ where: { id: recargaId, estado: "EMITINDO", paymentId: null }, data: { estado: "CRIANDO" } });
    return { ok: false, motivo: "cobranca_desabilitada", recargaId };
  }
  try {
    const payment = await asaasFetch<{ id?: string; invoiceUrl?: string }>("/payments", { method: "POST", body: JSON.stringify({
      customer: customerId, billingType: "PIX", value: r.valorCentavos / 100,
      dueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      description: "PedreirosBR — saldo de anúncios", externalReference: `anuncio:${recargaId}`,
    }) });
    if (!payment.id) throw new Error("recarga_sem_id");
    await prisma.anuncioRecarga.update({ where: { id: recargaId }, data: { paymentId: payment.id, estado: "EMITIDA", invoiceUrl: payment.invoiceUrl ?? null } });
    return payment.invoiceUrl ? { ok: true, link: payment.invoiceUrl, recargaId } : linkDaRecargaAnuncio(payment.id, recargaId);
  } catch {
    // Mesmo um timeout pode ter criado a cobrança no Asaas. Jamais repetir o POST. Avisa o operador: a recarga
    // ambígua não depende de o operador reparar sozinho na lista do painel.
    await prisma.anuncioRecarga.update({ where: { id: recargaId }, data: { estado: "REVISAO" } }).catch(() => {});
    await avisarOperadorRecargaRevisao(r.anunciante.codigo, recargaId, r.valorCentavos).catch(() => {});
    console.warn("[asaas] recarga de anúncio requer reconciliacao; nova emissao bloqueada");
    return { ok: false, motivo: "recarga_requer_revisao", recargaId };
  }
}

/** Aviso ao operador (sem PII) de recarga em revisão. Dedup por recargaId (uma ocorrência). */
async function avisarOperadorRecargaRevisao(codigoAnunciante: string, recargaId: string, valorCentavos: number): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const reais = (valorCentavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `anuncio-recarga-rev:${recargaId}`, recipient: operador, kind: "TEXT",
    payload: { text: `PedreirosBR — operador: recarga de anúncio do anunciante ${codigoAnunciante} (${reais}) entrou em REVISÃO (emissão ambígua). Confira no Asaas e no painel; nenhum saldo foi creditado automaticamente.` },
  }] });
}
