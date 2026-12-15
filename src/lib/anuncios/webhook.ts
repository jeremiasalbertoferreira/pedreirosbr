/**
 * Processamento do webhook Asaas para a RECARGA de anúncio (fase 20). Ramo NOVO e isolado: só trata
 * externalReference com prefixo "anuncio:". NÃO altera os ramos de LeadDelivery, assinatura e "extra:".
 *
 * A recarga só credita o saldo com VÍNCULO EXATO: paymentId gravado = payment.id, externalReference =
 * "anuncio:<id da recarga>", customer = customerId gravado, valor presente e igual, ambiente igual, e a
 * recarga em EMITIDA ou FALHOU (reconciliada, mas o Pix continua pagável). Crédito + NFS-e + estado na
 * MESMA transação. Divergência de uma recarga CORRELACIONADA (pela ref ou pelo paymentId) → REVISAO + aviso
 * ao operador, sem crédito. Pagamento chegando antes da persistência do paymentId → reprocessável (lança,
 * para retomar depois). Idempotente (WebhookReceipt via processarUmaVez no chamador). Evento sem recarga
 * correlacionada é ignorado (200).
 */
import { prisma } from "../db";
import { normalizarWhatsApp } from "../public-request";
import { registrarNotaFiscal } from "../nfse";
import { aplicarLancamentoTx } from "./saldo";

type EventoPagamento = {
  payment?: { id?: string; customer?: string; externalReference?: string; value?: number };
};

export type ResultadoRecargaWebhook = "ok" | "ignorado" | "retry";

export async function processarRecargaAnuncio(body: EventoPagamento, evento: string, recargaId: string, refRecargaId: string | null): Promise<ResultadoRecargaWebhook> {
  const pay = body.payment;
  if (!pay || typeof pay.id !== "string" || typeof pay.customer !== "string") return "ignorado";
  const paid = evento === "PAYMENT_RECEIVED" || evento === "PAYMENT_CONFIRMED";
  if (!paid) return "ignorado"; // atraso/estorno: conciliação manual/worker

  const r = await prisma.anuncioRecarga.findUnique({ where: { id: recargaId }, include: { anunciante: true } });
  if (!r) return "ignorado"; // id desconhecido (conta compartilhada): não é nossa

  const refAponta = refRecargaId === r.id;
  const correlaciona = r.paymentId === pay.id || refAponta;
  if (!correlaciona) return "ignorado"; // evento de outra cobrança

  // Estados terminais já tratados: idempotente, sem re-alertar.
  if (r.estado === "PAGA") return "ok";
  if (r.estado === "REVISAO") return "ok";

  // Pagamento chegou antes de a emissão persistir o paymentId (recarga ainda em curso): reprocessável.
  if (!r.paymentId && ["CRIANDO", "EMITINDO"].includes(r.estado)) throw new Error("recarga_pagamento_antecipado");

  const valorConfere = typeof pay.value === "number" && Math.round(pay.value * 100) === r.valorCentavos;
  const vinculoExato = ["EMITIDA", "FALHOU"].includes(r.estado) && r.paymentId === pay.id && refAponta &&
    !!r.customerId && r.customerId === pay.customer && valorConfere && r.environment === process.env.ASAAS_ENV;

  if (vinculoExato) {
    // Crédito (idempotente por paymentId) + NFS-e pendente + estado PAGA, atômicos.
    await prisma.$transaction(async (tx) => {
      const deb = await aplicarLancamentoTx(tx, { anuncianteId: r.anuncianteId, tipo: "CREDITO_RECARGA", valorCentavos: r.valorCentavos, referencia: pay.id! });
      if (!deb.ok) throw new Error("credito_recarga_falhou");
      await registrarNotaFiscal(tx, { origem: "RECARGA_ANUNCIO", paymentId: pay.id!, valorCentavos: r.valorCentavos, anuncianteId: r.anuncianteId });
      await tx.anuncioRecarga.updateMany({ where: { id: r.id, estado: { in: ["EMITIDA", "FALHOU"] } }, data: { estado: "PAGA", pagaEm: new Date() } });
    });
    return "ok";
  }

  // Divergente, porém correlacionada a ESTA recarga (ref ou paymentId): REVISAO + aviso, sem crédito.
  await prisma.anuncioRecarga.updateMany({ where: { id: r.id, estado: { in: ["CRIANDO", "EMITINDO", "EMITIDA", "FALHOU"] } }, data: { estado: "REVISAO" } });
  await avisarOperadorRevisao(r.anunciante.codigo, r.valorCentavos);
  return "ok";
}

async function avisarOperadorRevisao(codigoAnunciante: string, valorCentavos: number): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const reais = (valorCentavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `anuncio-recarga-rev:${codigoAnunciante}:${valorCentavos}`, recipient: operador, kind: "TEXT",
    payload: { text: `PedreirosBR — operador: recarga de anúncio do anunciante ${codigoAnunciante} (${reais}) entrou em REVISÃO por divergência no pagamento. Confira no Asaas e no painel; nenhum saldo foi creditado.` },
  }] }).catch(() => {});
}
