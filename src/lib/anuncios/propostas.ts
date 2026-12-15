/**
 * Propostas "propor e confirmar" (fase 21). Quando uma operação do agente passaria do teto da chave, ela não
 * é aplicada: cria-se uma AnuncioProposta PENDENTE (48 h) com a operação normalizada e um resumo legível. Um
 * humano aceita ou recusa no painel (com CSRF). Aceitar aplica a operação UMA ÚNICA vez (trava por updateMany)
 * usando as MESMAS funções de serviço do painel — portanto com todas as regras (saldo, vaga, moderação).
 */
import { prisma } from "../db";
import { ativarCampanha, editarCampanhaCpc } from "./campanhas";

export const PROPOSTA_VALIDADE_MS = 48 * 3600 * 1000;

export type AcaoProposta =
  | { tipo: "ativar_campanha"; campanhaId: string }
  | { tipo: "alterar_campanha"; campanhaId: string; patch: Record<string, unknown> };

/** Cria uma proposta PENDENTE (48 h). */
export async function criarProposta(anuncianteId: string, chaveId: string | null, acao: AcaoProposta, resumo: string) {
  return prisma.anuncioProposta.create({ data: {
    anuncianteId, chaveId, acao: acao as unknown as object, resumo,
    estado: "PENDENTE", expiraEm: new Date(Date.now() + PROPOSTA_VALIDADE_MS),
  } });
}

/** Estado público de uma proposta do anunciante (expira sozinha quando vencida). */
export async function estadoProposta(anuncianteId: string, id: string) {
  const p = await prisma.anuncioProposta.findFirst({ where: { id, anuncianteId } });
  if (!p) return null;
  let estado = p.estado;
  if (estado === "PENDENTE" && p.expiraEm <= new Date()) {
    await prisma.anuncioProposta.updateMany({ where: { id, estado: "PENDENTE" }, data: { estado: "EXPIRADA", resolvidaEm: new Date() } });
    estado = "EXPIRADA";
  }
  return { id: p.id, estado, resumo: p.resumo, expiraEm: p.expiraEm, createdAt: p.createdAt, resolvidaEm: p.resolvidaEm };
}

/** Propostas ainda pendentes (não vencidas) do anunciante, para o painel. */
export async function propostasPendentes(anuncianteId: string) {
  return prisma.anuncioProposta.findMany({
    where: { anuncianteId, estado: "PENDENTE", expiraEm: { gt: new Date() } },
    orderBy: { createdAt: "desc" }, take: 50,
  });
}

/** Aplica a operação da proposta (sem teto — o humano já confirmou). */
async function aplicarAcao(anuncianteId: string, acao: AcaoProposta): Promise<{ ok: boolean; erro?: string }> {
  if (acao.tipo === "ativar_campanha") {
    const r = await ativarCampanha(anuncianteId, acao.campanhaId);
    return { ok: r.ok, erro: r.erro };
  }
  if (acao.tipo === "alterar_campanha") {
    const r = await editarCampanhaCpc(anuncianteId, acao.campanhaId, acao.patch);
    return { ok: r.ok, erro: r.erro };
  }
  return { ok: false, erro: "acao_desconhecida" };
}

/**
 * Aceita uma proposta: reivindica (PENDENTE e não vencida → ACEITA) numa só operação e, se reivindicou, aplica
 * a operação uma única vez. Repetir a aceitação não reaplica (a segunda não reivindica).
 */
export async function aceitarProposta(anuncianteId: string, id: string): Promise<{ ok: boolean; erro?: string; aplicado?: { ok: boolean; erro?: string } }> {
  const claim = await prisma.anuncioProposta.updateMany({
    where: { id, anuncianteId, estado: "PENDENTE", expiraEm: { gt: new Date() } },
    data: { estado: "ACEITA", resolvidaEm: new Date() },
  });
  if (!claim.count) return { ok: false, erro: "proposta_indisponivel" };
  const p = await prisma.anuncioProposta.findUnique({ where: { id } });
  const aplicado = await aplicarAcao(anuncianteId, p!.acao as unknown as AcaoProposta);
  return { ok: true, aplicado };
}

/** Recusa uma proposta pendente. */
export async function recusarProposta(anuncianteId: string, id: string): Promise<{ ok: boolean }> {
  const r = await prisma.anuncioProposta.updateMany({
    where: { id, anuncianteId, estado: "PENDENTE" },
    data: { estado: "RECUSADA", resolvidaEm: new Date() },
  });
  return { ok: r.count > 0 };
}
