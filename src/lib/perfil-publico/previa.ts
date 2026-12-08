/**
 * Prévia PRIVADA do perfil (fase 8).
 *
 * Ao montar o rascunho, o profissional recebe um LINK MÁGICO que mostra exatamente como o perfil vai ficar
 * — antes de publicar. O link é de uso limitado (validade curta), guardado só em hash (mesmo padrão do
 * VerificationRequest / sessao.ts), a página responde `noindex` e nunca entra no sitemap. A prévia NÃO
 * torna o perfil público: só PUBLICAR faz isso.
 */
import { randomBytes, createHash } from "node:crypto";
import { prisma } from "../db";
import { SITE_URL } from "../../oficios";

/** Validade do link de prévia, em horas. Curta: é um rascunho em revisão, não um endereço durável. */
const PREVIA_VALIDADE_H = 72;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const tokenValido = (t: string | undefined | null) => typeof t === "string" && /^[a-f0-9]{48}$/.test(t);

/**
 * Gera (ou renova) o link privado de prévia e devolve a URL. Não publica nada. Invalida links de prévia
 * anteriores do mesmo número, para não acumular tokens vigentes (fica sempre um por profissional).
 */
export async function criarLinkPrevia(professionalId: string, whatsapp: string): Promise<string> {
  const token = randomBytes(24).toString("hex");
  await prisma.$transaction([
    prisma.verificationRequest.deleteMany({ where: { kind: "PERFIL_PREVIEW", whatsapp } }),
    prisma.verificationRequest.create({
      data: {
        tokenHash: sha(token), kind: "PERFIL_PREVIEW", whatsapp, data: { professionalId },
        expiresAt: new Date(Date.now() + PREVIA_VALIDADE_H * 3600000),
      },
    }),
  ]);
  return `${SITE_URL}/pedreiro/previa/${token}`;
}

/**
 * Resolve o token da prévia SEM consumir (pode ser reaberto dentro da validade). Devolve o professionalId
 * ou null se o token for inválido, de outro tipo ou vencido.
 */
export async function resolverPrevia(token: string): Promise<string | null> {
  if (!tokenValido(token)) return null;
  const req = await prisma.verificationRequest.findUnique({ where: { tokenHash: sha(token) } });
  if (!req || req.kind !== "PERFIL_PREVIEW" || req.expiresAt <= new Date()) return null;
  const professionalId = (req.data as Record<string, unknown>).professionalId;
  return typeof professionalId === "string" ? professionalId : null;
}
