/**
 * Edição do perfil por LINK MÁGICO (fase 2).
 *
 * O comando EDITAR PERFIL (WhatsApp do próprio pedreiro) gera um link de uso único, com validade de
 * 30 minutos, guardado só em hash (mesmo padrão do VerificationRequest). Abrir o link troca o token
 * por uma SESSÃO CURTA de 2 horas num cookie httpOnly/secure/sameSite=lax. A sessão também é guardada
 * só em hash, com um token de CSRF próprio exigido em cada ação de escrita da página de edição.
 */
import { randomBytes, createHash } from "node:crypto";
import { prisma } from "../db";
import { SITE_URL } from "../../oficios";

const LINK_VALIDADE_MIN = 30;
const SESSAO_VALIDADE_H = 2;

/** Nome do cookie da sessão de edição (httpOnly, secure, sameSite=lax). */
export const COOKIE_SESSAO = "pbr_edit";
export const SESSAO_MAX_AGE_SEG = SESSAO_VALIDADE_H * 3600;
/** Caminho do cookie: só vale dentro da área de edição. */
export const COOKIE_PATH = "/pedreiro/editar";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tokenValido = (t: string | undefined | null) => typeof t === "string" && /^[a-f0-9]{48}$/.test(t);

/** Gera o link de uso único e devolve a URL que abre a página de edição. */
export async function criarLinkEdicao(professionalId: string, whatsapp: string): Promise<string> {
  const token = randomBytes(24).toString("hex");
  await prisma.verificationRequest.create({
    data: {
      tokenHash: sha(token), kind: "PERFIL_EDIT", whatsapp, data: { professionalId },
      expiresAt: new Date(Date.now() + LINK_VALIDADE_MIN * 60000),
    },
  });
  return `${SITE_URL}/pedreiro/editar/entrar?t=${token}`;
}

/** Verifica (SEM consumir) se o token do link é válido: existe, é PERFIL_EDIT, não usado e não vencido. */
export async function linkEdicaoValido(token: string): Promise<boolean> {
  if (!tokenValido(token)) return false;
  const req = await prisma.verificationRequest.findUnique({ where: { tokenHash: sha(token) } });
  return !!req && req.kind === "PERFIL_EDIT" && !req.consumedAt && req.expiresAt > new Date();
}

/**
 * Consome o token do link (uso único, dentro da validade) e abre uma sessão. Devolve o valor do
 * cookie e o token de CSRF, ou null se o token for inválido, vencido ou já usado.
 */
export async function consumirLinkEdicao(token: string): Promise<{ cookie: string; csrf: string; maxAgeSeg: number } | null> {
  if (!tokenValido(token)) return null;
  const tokenHash = sha(token);
  return prisma.$transaction(async (tx) => {
    const req = await tx.verificationRequest.findUnique({ where: { tokenHash } });
    if (!req || req.kind !== "PERFIL_EDIT" || req.consumedAt || req.expiresAt <= new Date()) return null;
    const claimed = await tx.verificationRequest.updateMany({ where: { tokenHash, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!claimed.count) return null;
    const professionalId = (req.data as Record<string, unknown>).professionalId;
    if (typeof professionalId !== "string") return null;
    const cookie = randomBytes(24).toString("hex");
    const csrf = randomBytes(16).toString("hex");
    await tx.perfilEditSession.create({
      data: { tokenHash: sha(cookie), professionalId, csrfToken: csrf, expiresAt: new Date(Date.now() + SESSAO_MAX_AGE_SEG * 1000) },
    });
    return { cookie, csrf, maxAgeSeg: SESSAO_MAX_AGE_SEG };
  });
}

/** Sessão válida a partir do valor do cookie, ou null. */
export async function sessaoAtual(cookie: string | undefined): Promise<{ professionalId: string; csrf: string } | null> {
  if (!tokenValido(cookie)) return null;
  const s = await prisma.perfilEditSession.findUnique({ where: { tokenHash: sha(cookie!) } });
  if (!s || s.expiresAt <= new Date()) return null;
  return { professionalId: s.professionalId, csrf: s.csrfToken };
}

/** Encerra a sessão (logout). Idempotente. */
export async function encerrarSessao(cookie: string | undefined): Promise<void> {
  if (!tokenValido(cookie)) return;
  await prisma.perfilEditSession.deleteMany({ where: { tokenHash: sha(cookie!) } });
}
