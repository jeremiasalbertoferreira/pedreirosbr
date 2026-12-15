/**
 * Recarga de saldo pelo painel do anunciante (fase 20). Cria o registro durável (AnuncioRecarga em CRIANDO)
 * ANTES do POST ao Asaas e emite a cobrança Pix pelo padrão existente (gerarRecargaAnuncio). Respeita as
 * flags (ADS_COBRANCA_HABILITADA), o disjuntor e cobrancaAutomaticaHabilitada. Nunca repete o POST após falha.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { gerarRecargaAnuncio } from "../asaas";
import { adsCobrancaHabilitada, adsRecargaMinCentavos, adsRecargaMaxCentavos } from "./config";

export interface ResultadoRecarga {
  ok: boolean;
  erro?: string;
  link?: string;
  recargaId?: string;
}

export async function criarRecarga(anuncianteId: string, valorCentavos: number): Promise<ResultadoRecarga> {
  if (!adsCobrancaHabilitada()) return { ok: false, erro: "cobranca_desabilitada" };
  if (!Number.isInteger(valorCentavos) || valorCentavos < adsRecargaMinCentavos() || valorCentavos > adsRecargaMaxCentavos()) {
    return { ok: false, erro: "valor_fora_da_faixa" };
  }
  const anunciante = await prisma.anunciante.findUnique({ where: { id: anuncianteId } });
  if (!anunciante || anunciante.status !== "ATIVO") return { ok: false, erro: "anunciante_inativo" };
  // Anti-duplo-envio / anti-dois-Pix: no máximo UMA recarga ABERTA por anunciante (índice parcial único no
  // banco cobre CRIANDO|EMITINDO|EMITIDA|REVISAO). Reenvio/corrida reaproveita a aberta em vez de emitir outro
  // Pix; uma em REVISAO fica bloqueada até conciliação.
  return reaproveitarOuCriar(anuncianteId, valorCentavos);
}

async function reaproveitarOuCriar(anuncianteId: string, valorCentavos: number): Promise<ResultadoRecarga> {
  const aberta = await prisma.anuncioRecarga.findFirst({
    where: { anuncianteId, estado: { in: ["CRIANDO", "EMITINDO", "EMITIDA", "REVISAO"] } }, orderBy: { criadaEm: "desc" },
  });
  if (aberta) {
    if (aberta.estado === "REVISAO") return { ok: false, erro: "recarga_em_revisao", recargaId: aberta.id };
    const r = await gerarRecargaAnuncio(aberta.id);
    return r.ok && r.link ? { ok: true, link: r.link, recargaId: aberta.id } : { ok: false, erro: r.motivo ?? "falha", recargaId: aberta.id };
  }
  let recargaId: string;
  try {
    recargaId = (await prisma.anuncioRecarga.create({ data: { anuncianteId, valorCentavos, estado: "CRIANDO" } })).id;
  } catch (error) {
    // Corrida no índice parcial único: outra criação venceu. Reaproveita a aberta.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return reaproveitarOuCriar(anuncianteId, valorCentavos);
    throw error;
  }
  const r = await gerarRecargaAnuncio(recargaId);
  return r.ok && r.link ? { ok: true, link: r.link, recargaId } : { ok: false, erro: r.motivo ?? "falha", recargaId };
}

/** Extrato e recargas do anunciante para o painel. */
export async function extratoAnunciante(anuncianteId: string, limite = 50) {
  const [lancamentos, recargas] = await Promise.all([
    prisma.anuncioLancamento.findMany({ where: { anuncianteId }, orderBy: { createdAt: "desc" }, take: limite }),
    prisma.anuncioRecarga.findMany({ where: { anuncianteId }, orderBy: { criadaEm: "desc" }, take: limite }),
  ]);
  return { lancamentos, recargas };
}
