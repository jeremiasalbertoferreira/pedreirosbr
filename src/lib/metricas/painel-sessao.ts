/**
 * Acesso ao painel do operador (/admin/painel, fase 7) por LINK MÁGICO. Mesmo mecanismo do perfil
 * (src/lib/perfil-publico/sessao.ts): o link (uso único, 30 min) é guardado só em hash (VerificationRequest
 * kind PAINEL) e trocado por uma sessão curta num cookie httpOnly/secure/sameSite=lax. Nenhum token novo
 * em env: só quem manda PAINEL do número OWNER_ALERT_WHATSAPP recebe um link.
 */
import { randomBytes, createHash } from "node:crypto";
import { prisma } from "../db";
import { SITE_URL } from "../../oficios";
import { normalizarWhatsApp } from "../public-request";

const LINK_VALIDADE_MIN = 30;
const SESSAO_VALIDADE_MIN = 30;

export const COOKIE_SESSAO = "pbr_painel";
export const COOKIE_PATH = "/admin/painel";
export const SESSAO_MAX_AGE_SEG = SESSAO_VALIDADE_MIN * 60;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tokenValido = (t: string | undefined | null) => typeof t === "string" && /^[a-f0-9]{48}$/.test(t);

/** O remetente é o operador dono (OWNER_ALERT_WHATSAPP)? Comparação canônica. */
export function ehOperadorDono(whatsapp: string): boolean {
  const dono = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!dono) return false;
  const n = normalizarWhatsApp(whatsapp);
  return !!n && n === dono;
}

/** Gera o link de uso único do painel. Devolve a URL que abre o painel. */
export async function criarLinkPainel(whatsapp: string): Promise<string> {
  const token = randomBytes(24).toString("hex");
  await prisma.verificationRequest.create({
    data: { tokenHash: sha(token), kind: "PAINEL", whatsapp, data: {}, expiresAt: new Date(Date.now() + LINK_VALIDADE_MIN * 60000) },
  });
  return `${SITE_URL}/admin/painel/entrar?t=${token}`;
}

/** Verifica (SEM consumir) se o token do link do painel é válido. */
export async function linkPainelValido(token: string): Promise<boolean> {
  if (!tokenValido(token)) return false;
  const req = await prisma.verificationRequest.findUnique({ where: { tokenHash: sha(token) } });
  return !!req && req.kind === "PAINEL" && !req.consumedAt && req.expiresAt > new Date();
}

/** Consome o token (uso único, dentro da validade) e abre a sessão. Devolve o cookie, ou null. */
export async function consumirLinkPainel(token: string): Promise<{ cookie: string; maxAgeSeg: number } | null> {
  if (!tokenValido(token)) return null;
  const tokenHash = sha(token);
  return prisma.$transaction(async (tx) => {
    const req = await tx.verificationRequest.findUnique({ where: { tokenHash } });
    if (!req || req.kind !== "PAINEL" || req.consumedAt || req.expiresAt <= new Date()) return null;
    const claimed = await tx.verificationRequest.updateMany({ where: { tokenHash, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!claimed.count) return null;
    const cookie = randomBytes(24).toString("hex");
    await tx.painelSession.create({ data: { tokenHash: sha(cookie), expiresAt: new Date(Date.now() + SESSAO_MAX_AGE_SEG * 1000) } });
    return { cookie, maxAgeSeg: SESSAO_MAX_AGE_SEG };
  });
}

/** Sessão do painel válida a partir do valor do cookie? */
export async function sessaoPainelValida(cookie: string | undefined): Promise<boolean> {
  if (!tokenValido(cookie)) return false;
  const s = await prisma.painelSession.findUnique({ where: { tokenHash: sha(cookie!) } });
  return !!s && s.expiresAt > new Date();
}

/** Encerra a sessão (logout). Idempotente. */
export async function encerrarSessaoPainel(cookie: string | undefined): Promise<void> {
  if (!tokenValido(cookie)) return;
  await prisma.painelSession.deleteMany({ where: { tokenHash: sha(cookie!) } });
}
