import { prisma } from "./db";
import type { OutboundMessage } from "@prisma/client";
import { avisosFinanceirosHabilitados, enviarAvisoFinanceiro, enviarAvisoOperador, enviarAvisoOperadorFoto, enviarMensagemTexto, enviarNovoLead, enviarConviteTerritorio, paraFormatoInternacional, whatsappConfigurado, type ResultadoEnvio } from "./whatsapp";
import { situacaoAvisoOperador, textoAvisoFotoLivre, type SituacaoCidadeOperador } from "./aviso-operador";
import { getCidade } from "./data/cidades";
import { normalizarWhatsApp } from "./public-request";
import { janelaAberta } from "./contato-whatsapp";
import { cidadeTemAssinanteAtivo, inicioDaJanelaDeEntrega } from "./pedidos";
import { ofertaVagaCidadeHabilitada } from "./proposta";

/** Esperas, em minutos, antes da 2ª, 3ª e 4ª tentativa. Depois disso, REVIEW. */
const ESPERAS_MIN = [1, 5, 30];

/**
 * Sem repetição cega após timeout: SENT tem ID, REVIEW exige conciliação.
 * A única repetição automática é a recusa temporária declarada pela Meta
 * (ver ResultadoEnvio.retentavel), em que nada chegou a ser entregue.
 */
export async function processarOutbox() {
  if (!whatsappConfigurado()) return { processed: 0 };
  // Usar o relógio do banco em UTC (formato do Prisma) evita atrasos por
  // arredondamento de milissegundos ou diferença de horário entre servidores.
  const pending = await prisma.$queryRaw<OutboundMessage[]>`
    SELECT * FROM "OutboundMessage"
    WHERE state = 'PENDING' AND "nextAttemptAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::timestamp(3)
      AND (kind <> 'BILLING' OR ${avisosFinanceirosHabilitados()})
    ORDER BY "createdAt" ASC LIMIT 10
  `;
  let processed = 0;
  for (const job of pending) {
    const claimed = await prisma.outboundMessage.updateMany({ where: { key: job.key, state: "PENDING" }, data: { state: "SENDING", attempts: { increment: 1 } } });
    if (!claimed.count) continue;
    const payload = job.payload as Record<string, string>;
    // Trava da oferta antiga: convite de vaga por cidade pendente não é enviado com a flag desligada.
    if (job.kind === "INVITE" && !ofertaVagaCidadeHabilitada()) {
      await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
      continue;
    }
    let billingCity = "";
    if (job.kind === "BILLING") {
      const billing = await prisma.billingSubscription.findUnique({ where: { professionalId: payload.professionalId }, include: { professional: true } });
      const valid = billing?.subscriptionId === payload.subscriptionId && billing.professional.whatsapp === job.recipient &&
        (payload.action === "CANCELLED" ? billing.state === "CANCELLED" && billing.cancellationState === "CONFIRMED" :
          payload.action === "PAID" && billing.state === "READY" && billing.activePaymentId === payload.paymentId &&
          billing.professional.status === "assinante" && !["PROCESSING", "SUBMITTED", "REVIEW"].includes(billing.cancellationState ?? ""));
      if (!valid) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Derivar da assinatura verificada, inclusive para jobs antigos sem city.
      // Nunca extrair parâmetros do texto livre armazenado no payload.
      const city = getCidade(billing.territorySlug);
      billingCity = city ? `${city.nome}/${city.uf}` : billing.territorySlug;
    }
    if (job.kind === "LEAD") {
      const pro = await prisma.professional.findUnique({ where: { id: payload.professionalId } });
      const seat = pro ? await prisma.territorySeat.findUnique({ where: { territorySlug: pro.territorySlug } }) : null;
      // O pedido pode vencer ou ter o consentimento revogado enquanto espera na fila.
      const lead = payload.leadId && await prisma.lead.findUnique({
        where: {
          id: payload.leadId, territorySlug: pro?.territorySlug,
          consentAt: { not: null }, verifiedAt: { not: null },
          createdAt: { gte: inicioDaJanelaDeEntrega() }, deliveryState: "QUEUED",
        },
        select: { id: true },
      });
      // O pedido não é elegível agora (profissional pausado por PARAR PEDIDOS, sem assento, etc.) mas o
      // envio NÃO começou: devolve o pedido à fila (WAITING_PROFESSIONAL) e remove este job, para que a
      // distribuição reenfileire quando o profissional voltar — e para que a expiração de 7 dias o alcance.
      // REVIEW fica reservado a envios incertos (falha/timeout depois de tentar enviar).
      if (lead && (pro?.status !== "assinante" || !pro.verifiedAt || !pro.recebePedidos || seat?.professionalId !== pro.id)) {
        await prisma.$transaction([
          prisma.lead.updateMany({ where: { id: lead.id, deliveryState: "QUEUED" }, data: { deliveryState: "WAITING_PROFESSIONAL" } }),
          prisma.outboundMessage.delete({ where: { key: job.key } }),
        ]);
        continue;
      }
      // O pedido sumiu, venceu ou teve o consentimento revogado enquanto esperava: nada a entregar.
      if (!lead) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
    }
    let telefoneDoPedido = "";
    let situacaoOperador: SituacaoCidadeOperador | undefined;
    let resultadoFoto: ResultadoEnvio | undefined;
    if (job.kind === "ALERT_FOTO") {
      // Aviso ao operador sobre uma foto nova para moderar. Só sai para o número configurado.
      const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
      const codigo = String(payload.codigo ?? "");
      if (!operador || operador !== normalizarWhatsApp(job.recipient) || !/^[a-z0-9]{4,16}$/.test(codigo)) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      // Dentro da janela de 24h do operador, texto livre; fora dela, o modelo aprovado. O link de prévia
      // (privado, no-store/noindex) vai na mensagem para o operador conferir a foto antes de decidir.
      const previewUrl = typeof payload.previewUrl === "string" ? payload.previewUrl : undefined;
      const aberta = await janelaAberta(prisma, paraFormatoInternacional(operador));
      resultadoFoto = aberta
        ? await enviarMensagemTexto(operador, textoAvisoFotoLivre(codigo, previewUrl))
        : await enviarAvisoOperadorFoto(operador, codigo, previewUrl);
    }
    if (job.kind === "ALERT") {
      // Aviso interno ao operador sobre pedido autorizado. O telefone do cliente é lido
      // na hora do envio e só segue para o número configurado como operador.
      const lead = await prisma.lead.findUnique({ where: { id: payload.leadId } });
      const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
      // Não avisar sobre pedido expirado, revogado ou fora do prazo: o telefone não deve mais circular.
      const vivoParaAviso = !!lead?.verifiedAt && !!lead.consentAt &&
        lead.createdAt >= inicioDaJanelaDeEntrega() &&
        !["EXPIRED", "REVOKED", "DUPLICATE"].includes(lead.deliveryState);
      if (!vivoParaAviso || !operador || operador !== normalizarWhatsApp(job.recipient)) {
        await prisma.outboundMessage.update({ where: { key: job.key }, data: { state: "REVIEW" } });
        continue;
      }
      telefoneDoPedido = lead.whatsapp;
      const temAssinanteAtivo = await cidadeTemAssinanteAtivo(prisma, lead.territorySlug);
      const profissionaisCadastrados = await prisma.professional.count({ where: { territorySlug: lead.territorySlug } });
      situacaoOperador = situacaoAvisoOperador({ profissionaisCadastrados, temAssinanteAtivo });
    }
    const result = job.kind === "BILLING" ? await enviarAvisoFinanceiro(job.recipient, payload.action, billingCity)
      : job.kind === "ALERT_FOTO" ? resultadoFoto!
      : job.kind === "ALERT" ? await enviarAvisoOperador(job.recipient, payload.city, payload.summary, telefoneDoPedido, situacaoOperador!)
      : job.kind === "TEXT" ? await enviarMensagemTexto(job.recipient, payload.text)
      : job.kind === "LEAD" ? await enviarNovoLead(job.recipient, payload.city, payload.summary, payload.phone)
      : job.kind === "INVITE" ? await enviarConviteTerritorio(job.recipient, payload.name, payload.city, 1)
      : { ok: false, messageId: undefined } as ResultadoEnvio;
    const espera = !result.ok && result.retentavel ? ESPERAS_MIN[job.attempts] : undefined;
    if (espera !== undefined) {
      await prisma.outboundMessage.update({ where: { key: job.key }, data: {
        state: "PENDING", nextAttemptAt: new Date(Date.now() + espera * 60000),
      } });
      processed++;
      continue;
    }
    await prisma.outboundMessage.update({ where: { key: job.key }, data: {
      state: result.ok && result.messageId ? "SENT" : "REVIEW", messageId: result.messageId,
    } });
    if (result.messageId) await reconciliarEntrega(result.messageId);
    processed++;
  }
  return { processed };
}

async function reconciliarEntrega(messageId: string) {
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT key FROM "OutboundMessage" WHERE "messageId" = ${messageId} FOR UPDATE`;
    const job = await tx.outboundMessage.findUnique({ where: { messageId } });
    const receipt = await tx.messageDelivery.findUnique({ where: { messageId } });
    if (!job || !receipt || job.state === "DELIVERED") return;
    const delivered = receipt.state === "DELIVERED";
    await tx.outboundMessage.update({ where: { key: job.key }, data: { state: delivered ? "DELIVERED" : "REVIEW" } });
    if (job.kind === "LEAD") {
      const p = job.payload as { leadId: string };
      await tx.lead.update({ where: { id: p.leadId }, data: { distribuido: delivered, deliveryState: delivered ? "DELIVERED" : "REVIEW" } });
    }
  });
}

export async function registrarEntregas(payload: unknown) {
  const body = payload as { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; statuses?: { id?: string; status?: string }[] } }[] }[] };
  for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
    if (c.value?.metadata?.phone_number_id !== process.env.WHATSAPP_PHONE_NUMBER_ID) continue;
    for (const s of c.value?.statuses ?? []) {
      if (typeof s.id !== "string" || s.id.length > 512 || !["delivered", "read", "failed"].includes(s.status ?? "")) continue;
      const state = s.status === "failed" ? "FAILED" : "DELIVERED";
      await prisma.messageDelivery.upsert({ where: { messageId: s.id }, create: { messageId: s.id, state },
        update: state === "DELIVERED" ? { state } : {} });
      await reconciliarEntrega(s.id);
    }
  }
}
