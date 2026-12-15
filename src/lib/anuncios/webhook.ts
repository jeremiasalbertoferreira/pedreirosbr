/**
 * Processamento do webhook Asaas para a RECARGA de anúncio (fase 20). Ramo NOVO e isolado: só trata
 * externalReference com prefixo "anuncio:". NÃO altera os ramos de LeadDelivery, assinatura e "extra:".
 *
 * A recarga só credita o saldo com VÍNCULO EXATO: paymentId gravado = payment.id, externalReference =
 * "anuncio:<id da recarga>", customer = customerId gravado, valor presente e igual, ambiente igual.
 * Qualquer divergência → recarga em REVISAO + aviso ao operador (sem PII) e NENHUM crédito. Idempotente
 * (WebhookReceipt via processarUmaVez no chamador). Evento de outro sistema (sem recarga) é ignorado (200).
 */
import { prisma } from "../db";
import { normalizarWhatsApp } from "../public-request";
import { registrarNotaFiscal } from "../nfse";
import { creditarRecarga } from "./saldo";

type EventoPagamento = {
  payment?: { id?: string; customer?: string; externalReference?: string; value?: number };
};

export type ResultadoRecargaWebhook = "ok" | "ignorado" | "retry";

/**
 * Trata um evento de pagamento correlacionado a uma recarga de anúncio. `recargaId` foi resolvido pelo
 * paymentId gravado (autoritativo) ou pela ref "anuncio:<id>". A ativação exige o vínculo COMPLETO.
 * Deve rodar DENTRO de processarUmaVez (idempotência por eventId).
 */
export async function processarRecargaAnuncio(body: EventoPagamento, evento: string, recargaId: string, refRecargaId: string | null): Promise<ResultadoRecargaWebhook> {
  const pay = body.payment;
  if (!pay || typeof pay.id !== "string" || typeof pay.customer !== "string") return "ignorado";
  const r = await prisma.anuncioRecarga.findUnique({ where: { id: recargaId }, include: { anunciante: true } });
  if (!r) return "ignorado"; // id desconhecido (conta compartilhada): não é nossa
  const paid = evento === "PAYMENT_RECEIVED" || evento === "PAYMENT_CONFIRMED";
  if (!paid) return "ignorado"; // atraso/estorno: conciliação manual/worker

  // Correlação autoritativa: o paymentId desta cobrança foi gravado nesta recarga.
  const mesmoPagamento = r.paymentId === pay.id;
  if (!mesmoPagamento) return "ignorado"; // evento de outra cobrança

  const valorConfere = typeof pay.value === "number" && Math.round(pay.value * 100) === r.valorCentavos;
  const vinculoExato = r.estado === "EMITIDA" && r.paymentId === pay.id && refRecargaId === r.id &&
    !!r.customerId && r.customerId === pay.customer && valorConfere && r.environment === process.env.ASAAS_ENV;

  if (!vinculoExato) {
    // Pagamento desta cobrança porém divergente: REVISAO (só em aberto), aviso ao operador sem PII. Sem crédito.
    if (["CRIANDO", "EMITIDA"].includes(r.estado)) {
      await prisma.anuncioRecarga.update({ where: { id: r.id }, data: { estado: "REVISAO" } });
      await avisarOperadorRevisao(r.anunciante.codigo, r.valorCentavos);
    }
    return "ok";
  }

  // Vínculo exato: credita o saldo (idempotente por paymentId), registra a pendência de NFS-e e marca PAGA.
  const credito = await creditarRecarga(r.anuncianteId, r.valorCentavos, pay.id);
  if (!credito.ok) return "retry";
  await registrarNotaFiscal(prisma, { origem: "RECARGA_ANUNCIO", paymentId: pay.id, valorCentavos: r.valorCentavos, anuncianteId: r.anuncianteId });
  await prisma.anuncioRecarga.updateMany({ where: { id: r.id, estado: "EMITIDA" }, data: { estado: "PAGA", pagaEm: new Date() } });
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
