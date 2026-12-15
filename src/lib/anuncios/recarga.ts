/**
 * Recarga de saldo pelo painel do anunciante (fase 20). Cria o registro durável (AnuncioRecarga em CRIANDO)
 * ANTES do POST ao Asaas e emite a cobrança Pix pelo padrão existente (gerarRecargaAnuncio). Respeita as
 * flags (ADS_COBRANCA_HABILITADA), o disjuntor e cobrancaAutomaticaHabilitada. Nunca repete o POST após falha.
 */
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
  // Anti-duplo-envio: reutiliza uma recarga ABERTA do MESMO valor (EMITIDA devolve o link; CRIANDO reemite)
  // em vez de criar outra cobrança. Recargas de valores diferentes continuam sendo cobranças distintas.
  const aberta = await prisma.anuncioRecarga.findFirst({
    where: { anuncianteId, valorCentavos, estado: { in: ["CRIANDO", "EMITINDO", "EMITIDA"] } }, orderBy: { criadaEm: "desc" },
  });
  const recarga = aberta ?? await prisma.anuncioRecarga.create({ data: { anuncianteId, valorCentavos, estado: "CRIANDO" } });
  const r = await gerarRecargaAnuncio(recarga.id);
  if (r.ok && r.link) return { ok: true, link: r.link, recargaId: recarga.id };
  return { ok: false, erro: r.motivo ?? "falha", recargaId: recarga.id };
}

/** Extrato e recargas do anunciante para o painel. */
export async function extratoAnunciante(anuncianteId: string, limite = 50) {
  const [lancamentos, recargas] = await Promise.all([
    prisma.anuncioLancamento.findMany({ where: { anuncianteId }, orderBy: { createdAt: "desc" }, take: limite }),
    prisma.anuncioRecarga.findMany({ where: { anuncianteId }, orderBy: { criadaEm: "desc" }, take: limite }),
  ]);
  return { lancamentos, recargas };
}
