/**
 * Sessão do painel do anunciante (fase 20). Mesmo mecanismo do perfil (src/lib/perfil-publico/sessao.ts):
 * um link de uso único (VerificationRequest kind ANUNCIANTE_LOGIN, 30 min) é trocado por uma SESSÃO CURTA
 * de 2 h num cookie httpOnly/secure/sameSite=lax, guardada só em hash, com CSRF próprio exigido em cada POST.
 */
import { randomBytes, createHash } from "node:crypto";
import { prisma } from "../db";

const LINK_VALIDADE_MIN = 30;
const SESSAO_VALIDADE_H = 2;

export const COOKIE_SESSAO = "pbr_anunciante";
export const COOKIE_PATH = "/anuncie/painel";
export const SESSAO_MAX_AGE_SEG = SESSAO_VALIDADE_H * 3600;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tokenValido = (t: string | undefined | null) => typeof t === "string" && /^[a-f0-9]{48}$/.test(t);

/** Cria um link de login de uso único para um anunciante. Devolve o token (a URL é montada pelo chamador). */
export async function criarTokenLoginAnunciante(anuncianteId: string, whatsapp: string, tx?: typeof prisma): Promise<string> {
  const db = tx ?? prisma;
  const token = randomBytes(24).toString("hex");
  await db.verificationRequest.create({ data: {
    tokenHash: sha(token), kind: "ANUNCIANTE_LOGIN", whatsapp, data: { anuncianteId },
    expiresAt: new Date(Date.now() + LINK_VALIDADE_MIN * 60000),
  } });
  return token;
}

/** Verifica (sem consumir) o token do link de login. */
export async function linkLoginValido(token: string): Promise<boolean> {
  if (!tokenValido(token)) return false;
  const req = await prisma.verificationRequest.findUnique({ where: { tokenHash: sha(token) } });
  return !!req && req.kind === "ANUNCIANTE_LOGIN" && !req.consumedAt && req.expiresAt > new Date();
}

/** Consome o token (uso único, na validade) e abre a sessão. Devolve o cookie + CSRF, ou null. */
export async function consumirLoginAnunciante(token: string): Promise<{ cookie: string; csrf: string; maxAgeSeg: number } | null> {
  if (!tokenValido(token)) return null;
  const tokenHash = sha(token);
  return prisma.$transaction(async (tx) => {
    const req = await tx.verificationRequest.findUnique({ where: { tokenHash } });
    if (!req || req.kind !== "ANUNCIANTE_LOGIN" || req.consumedAt || req.expiresAt <= new Date()) return null;
    const claimed = await tx.verificationRequest.updateMany({ where: { tokenHash, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!claimed.count) return null;
    const anuncianteId = (req.data as Record<string, unknown>).anuncianteId;
    if (typeof anuncianteId !== "string") return null;
    const anunciante = await tx.anunciante.findUnique({ where: { id: anuncianteId } });
    if (!anunciante || anunciante.status === "SUSPENSO") return null;
    const cookie = randomBytes(24).toString("hex");
    const csrf = randomBytes(16).toString("hex");
    await tx.anuncianteSessao.create({ data: { tokenHash: sha(cookie), anuncianteId, csrfToken: csrf, expiresAt: new Date(Date.now() + SESSAO_MAX_AGE_SEG * 1000) } });
    return { cookie, csrf, maxAgeSeg: SESSAO_MAX_AGE_SEG };
  });
}

/** Sessão válida a partir do valor do cookie, ou null. Suspenso perde o acesso. */
export async function sessaoAnunciante(cookie: string | undefined): Promise<{ anuncianteId: string; csrf: string } | null> {
  if (!tokenValido(cookie)) return null;
  const s = await prisma.anuncianteSessao.findUnique({ where: { tokenHash: sha(cookie!) }, include: { anunciante: true } });
  if (!s || s.expiresAt <= new Date() || s.anunciante.status === "SUSPENSO") return null;
  return { anuncianteId: s.anuncianteId, csrf: s.csrfToken };
}

/** Encerra a sessão (sair). Idempotente. */
export async function encerrarSessaoAnunciante(cookie: string | undefined): Promise<void> {
  if (!tokenValido(cookie)) return;
  await prisma.anuncianteSessao.deleteMany({ where: { tokenHash: sha(cookie!) } });
}
