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

  const existe = await prisma.anuncioRecarga.findUnique({ where: { id: recargaId }, select: { id: true } });
  if (!existe) return "ignorado"; // id desconhecido (conta compartilhada): não é nossa

  // Toda a decisão (validar vínculo + estado + crédito + NFS-e + transição) numa transação, sob trava da
  // linha da recarga — serializa eventos concorrentes do MESMO pagamento (RECEBIDO x CONFIRMADO).
  let aviso: { codigo: string; valor: number } | null = null;
  let reprocessar = false;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AnuncioRecarga" WHERE "id" = ${recargaId} FOR UPDATE`;
    const r = await tx.anuncioRecarga.findUnique({ where: { id: recargaId }, include: { anunciante: true } });
    if (!r) return;
    const refAponta = refRecargaId === r.id;
    const correlaciona = r.paymentId === pay.id || refAponta;
    if (!correlaciona) return; // evento de outra cobrança
    if (r.estado === "PAGA") return; // idempotente

    // Pagamento chegou antes de a emissão persistir o paymentId (recarga ainda em curso): reprocessável.
    if (!r.paymentId && ["CRIANDO", "EMITINDO"].includes(r.estado)) { reprocessar = true; return; }

    const valorConfere = typeof pay.value === "number" && Math.round(pay.value * 100) === r.valorCentavos;
    // Vínculo exato prova que o dinheiro entrou para ESTA recarga: credita mesmo que ela esteja em REVISAO
    // (emissão ambígua que de fato criou o Pix) ou FALHOU (reconciliada após 7 dias e paga depois).
    const vinculoExato = ["EMITIDA", "FALHOU", "REVISAO"].includes(r.estado) && r.paymentId === pay.id && refAponta &&
      !!r.customerId && r.customerId === pay.customer && valorConfere && r.environment === process.env.ASAAS_ENV;

    if (vinculoExato) {
      const deb = await aplicarLancamentoTx(tx, { anuncianteId: r.anuncianteId, tipo: "CREDITO_RECARGA", valorCentavos: r.valorCentavos, referencia: pay.id! });
      if (!deb.ok) throw new Error("credito_recarga_falhou");
      await registrarNotaFiscal(tx, { origem: "RECARGA_ANUNCIO", paymentId: pay.id!, valorCentavos: r.valorCentavos, anuncianteId: r.anuncianteId });
      await tx.anuncioRecarga.update({ where: { id: r.id }, data: { estado: "PAGA", pagaEm: new Date() } });
      return;
    }
    // Divergente, correlacionada a ESTA recarga: REVISAO + aviso (uma vez), sem crédito. Já em REVISAO: não re-alerta.
    if (r.estado !== "REVISAO") {
      await tx.anuncioRecarga.updateMany({ where: { id: r.id, estado: { in: ["CRIANDO", "EMITINDO", "EMITIDA", "FALHOU"] } }, data: { estado: "REVISAO" } });
      aviso = { codigo: r.anunciante.codigo, valor: r.valorCentavos };
    }
  });
  if (reprocessar) throw new Error("recarga_pagamento_antecipado");
  if (aviso) await avisarOperadorRevisao(recargaId, aviso);
  return "ok";
}

async function avisarOperadorRevisao(recargaId: string, info: { codigo: string; valor: number }): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const reais = (info.valor / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  // Dedup por recargaId (uma ocorrência): recargas distintas de mesmo valor não se suprimem.
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `anuncio-recarga-rev:${recargaId}`, recipient: operador, kind: "TEXT",
    payload: { text: `PedreirosBR — operador: recarga de anúncio do anunciante ${info.codigo} (${reais}) entrou em REVISÃO por divergência no pagamento. Confira no Asaas e no painel; nenhum saldo foi creditado.` },
  }] }).catch(() => {});
}
