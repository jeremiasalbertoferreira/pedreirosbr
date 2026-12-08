/**
 * Portfólio de fotos do perfil público (fase 2).
 *
 * As fotos são guardadas no PRÓPRIO Postgres (tabela ProfilePhoto), já processadas: WebP, no máximo
 * 1600 px no lado maior, ~400 KB, SEM metadados (EXIF/GPS). Entram como PENDENTE e só aparecem na
 * página pública depois de APROVADA pelo operador. Toda ação de moderação fica registrada
 * (PhotoModerationLog), nunca com os bytes da imagem.
 *
 * Limites (decisão do dono): até 8 fotos publicadas por profissional, entrada até 6 MB.
 */
import { randomBytes } from "node:crypto";
import sharp, { type OutputInfo } from "sharp";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { normalizarWhatsApp } from "../public-request";
import { portfolioAtivo } from "./config";
import { STATUS_SEM_PERFIL } from "./dados";

export const MAX_FOTOS_PUBLICADAS = 8;
export const MAX_ENTRADA_BYTES = 6 * 1024 * 1024; // 6 MB na entrada
export const MAX_SAIDA_BYTES = 400 * 1024; // ~400 KB na saída
export const MAX_LADO = 1600; // px no lado maior
const QUALIDADE_INICIAL = 82;
const QUALIDADE_MINIMA = 30;

/** Só estes formatos decodificáveis são aceitos. HEIC costuma ser relatado como "heif". */
const FORMATOS_ACEITOS = ["jpeg", "png", "webp", "heif"];

export type ResultadoProcessamento =
  | { ok: true; bytes: Uint8Array<ArrayBuffer>; contentType: "image/webp"; largura: number; altura: number; tamanho: number }
  | { ok: false; motivo: "vazia" | "muito_grande" | "ilegivel" | "formato_invalido" };

/**
 * Processa uma imagem de entrada para o formato de publicação. Rejeita o que não for
 * JPEG/PNG/WebP/HEIC decodificável ou passar de 6 MB. Respeita a orientação EXIF (rotate())
 * ANTES de descartar os metadados; a saída WebP não carrega EXIF nem GPS (sharp não copia
 * metadados por padrão — não chamamos withMetadata). Reduz a qualidade se passar de ~400 KB.
 */
export async function processarImagem(input: Buffer): Promise<ResultadoProcessamento> {
  if (!Buffer.isBuffer(input) || input.length === 0) return { ok: false, motivo: "vazia" };
  if (input.length > MAX_ENTRADA_BYTES) return { ok: false, motivo: "muito_grande" };

  let formato: string | undefined;
  try {
    const meta = await sharp(input, { limitInputPixels: 50_000_000 }).metadata();
    formato = meta.format;
  } catch {
    return { ok: false, motivo: "ilegivel" };
  }
  if (!formato || !FORMATOS_ACEITOS.includes(formato)) return { ok: false, motivo: "formato_invalido" };

  let qualidade = QUALIDADE_INICIAL;
  let saida: { data: Buffer; info: OutputInfo };
  try {
    for (;;) {
      saida = await sharp(input, { limitInputPixels: 50_000_000 })
        .rotate() // respeita a orientação EXIF antes de a imagem ser achatada em WebP
        .resize({ width: MAX_LADO, height: MAX_LADO, fit: "inside", withoutEnlargement: true })
        .webp({ quality: qualidade, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      if (saida.data.length <= MAX_SAIDA_BYTES || qualidade <= QUALIDADE_MINIMA) break;
      qualidade -= 12;
      if (qualidade < QUALIDADE_MINIMA) qualidade = QUALIDADE_MINIMA;
    }
  } catch {
    return { ok: false, motivo: "ilegivel" };
  }
  return {
    ok: true,
    bytes: Uint8Array.from(saida.data),
    contentType: "image/webp",
    largura: saida.info.width,
    altura: saida.info.height,
    tamanho: saida.data.length,
  };
}

const COD_ALFABETO = "abcdefghjkmnpqrstuvwxyz23456789"; // sem 0/o/1/l/i, para ditar por telefone

/** Código curto aleatório da foto, usado na moderação e na URL da imagem. Nunca é o id interno. */
export function gerarCodigoFoto(): string {
  return Array.from(randomBytes(6), (b) => COD_ALFABETO[b % COD_ALFABETO.length]).join("");
}

/** Fotos que contam para o limite de 8: pendentes + aprovadas (removidas não contam). */
export async function contarFotosPublicadas(professionalId: string): Promise<number> {
  return prisma.profilePhoto.count({ where: { professionalId, status: { in: ["PENDENTE", "APROVADA"] } } });
}

export type MotivoRecusa = "desligado" | "limite" | "codigo" | "vazia" | "muito_grande" | "ilegivel" | "formato_invalido";
export type ResultadoAdicao = { ok: true; codigo: string } | { ok: false; motivo: MotivoRecusa };

/**
 * Processa e grava uma foto nova como PENDENTE. O aceite da licença (foto própria/autorizada, sem
 * rostos nem endereço de cliente) é registrado em licencaAceitaEm — quem chama já coletou esse aceite.
 */
export async function adicionarFotoPendente(
  professionalId: string,
  input: Buffer,
  origem: "whatsapp" | "upload",
): Promise<ResultadoAdicao> {
  if (!portfolioAtivo()) return { ok: false, motivo: "desligado" };
  if ((await contarFotosPublicadas(professionalId)) >= MAX_FOTOS_PUBLICADAS) return { ok: false, motivo: "limite" };
  const proc = await processarImagem(input);
  if (!proc.ok) return { ok: false, motivo: proc.motivo };

  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const codigo = gerarCodigoFoto();
    try {
      const ordem = await contarFotosPublicadas(professionalId);
      if (ordem >= MAX_FOTOS_PUBLICADAS) return { ok: false, motivo: "limite" };
      await prisma.profilePhoto.create({
        data: {
          professionalId, codigo, status: "PENDENTE", bytes: proc.bytes, contentType: proc.contentType,
          largura: proc.largura, altura: proc.altura, tamanhoBytes: proc.tamanho, ordem, origem,
          licencaAceitaEm: new Date(),
        },
      });
      await prisma.photoModerationLog.create({ data: { photoCodigo: codigo, professionalId, acao: "ENVIADA", ator: "pedreiro" } });
      return { ok: true, codigo };
    } catch (e) {
      // Colisão do código aleatório (unique): tenta outro.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
    }
  }
  return { ok: false, motivo: "codigo" };
}

/**
 * Enfileira o aviso ao operador de que há uma foto nova para moderar (pelo caminho da outbox).
 * Idempotente por código. No envio, a outbox decide entre texto livre (janela de 24h aberta) e o
 * modelo aprovado aviso_operador (fora da janela). Sem OWNER_ALERT_WHATSAPP, não enfileira nada.
 */
export async function notificarOperadorFotoNova(codigo: string): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  await prisma.outboundMessage.createMany({
    skipDuplicates: true,
    data: [{ key: `alert-foto:${codigo}`, recipient: operador, kind: "ALERT_FOTO", payload: { codigo } }],
  });
}

/** Aprova uma foto pendente (só o operador chama). Idempotente. */
export async function aprovarFoto(codigo: string, ator = "operador"): Promise<{ ok: boolean; professionalId?: string; jaAprovada?: boolean }> {
  const foto = await prisma.profilePhoto.findUnique({ where: { codigo }, select: { status: true, professionalId: true } });
  if (!foto || foto.status === "REMOVIDA") return { ok: false };
  if (foto.status === "APROVADA") return { ok: true, professionalId: foto.professionalId, jaAprovada: true };
  const r = await prisma.profilePhoto.updateMany({ where: { codigo, status: "PENDENTE" }, data: { status: "APROVADA", moderadaEm: new Date(), moderadaPor: ator } });
  if (r.count) await prisma.photoModerationLog.create({ data: { photoCodigo: codigo, professionalId: foto.professionalId, acao: "APROVADA", ator } });
  return { ok: true, professionalId: foto.professionalId };
}

/**
 * Remove (despublica) uma foto. Funciona tanto para pendente quanto para já aprovada.
 * Se professionalId for passado, só remove foto daquele profissional (o próprio pedreiro removendo
 * as dele); sem ele, remove de qualquer um (operador). Guarda a linha para auditoria; o status
 * REMOVIDA tira a foto da página pública e da rota de imagem.
 */
export async function removerFoto(codigo: string, opts: { professionalId?: string; ator: string }): Promise<{ ok: boolean; professionalId?: string }> {
  const where = opts.professionalId ? { codigo, professionalId: opts.professionalId } : { codigo };
  const foto = await prisma.profilePhoto.findFirst({ where, select: { id: true, status: true, professionalId: true } });
  if (!foto || foto.status === "REMOVIDA") return { ok: false };
  await prisma.profilePhoto.update({ where: { id: foto.id }, data: { status: "REMOVIDA", moderadaEm: new Date(), moderadaPor: opts.ator } });
  await prisma.photoModerationLog.create({ data: { photoCodigo: codigo, professionalId: foto.professionalId, acao: "REMOVIDA", ator: opts.ator } });
  return { ok: true, professionalId: foto.professionalId };
}

export type FotoGaleria = { codigo: string; largura: number; altura: number };

/** Fotos APROVADAS para a galeria pública, em ordem. Vazio se o portfólio estiver desligado. */
export async function listarFotosAprovadas(professionalId: string): Promise<FotoGaleria[]> {
  if (!portfolioAtivo()) return [];
  const rows = await prisma.profilePhoto.findMany({
    where: { professionalId, status: "APROVADA" },
    select: { codigo: true, largura: true, altura: true },
    orderBy: [{ ordem: "asc" }, { criadaEm: "asc" }],
    take: MAX_FOTOS_PUBLICADAS,
  });
  return rows;
}

export type FotoEdicao = { codigo: string; status: string; largura: number; altura: number };

/** Fotos do pedreiro para a tela de edição: pendentes e aprovadas (não removidas), com o status. */
export async function listarFotosDoPerfil(professionalId: string): Promise<FotoEdicao[]> {
  const rows = await prisma.profilePhoto.findMany({
    where: { professionalId, status: { in: ["PENDENTE", "APROVADA"] } },
    select: { codigo: true, status: true, largura: true, altura: true },
    orderBy: [{ ordem: "asc" }, { criadaEm: "asc" }],
    take: MAX_FOTOS_PUBLICADAS,
  });
  return rows;
}

/**
 * Bytes de uma foto para servir pela rota de imagem. Só devolve se o portfólio está ativo, o perfil
 * está publicado e ativo, o slug bate e a foto está APROVADA. Em qualquer outro caso devolve null (404).
 */
export async function buscarFotoParaServir(slug: string, codigo: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!portfolioAtivo()) return null;
  const foto = await prisma.profilePhoto.findUnique({
    where: { codigo },
    select: {
      status: true, bytes: true, contentType: true,
      professional: { select: { slug: true, perfilPublicoOptIn: true, verifiedAt: true, status: true } },
    },
  });
  if (!foto || foto.status !== "APROVADA") return null;
  const p = foto.professional;
  if (!p || p.slug !== slug || !p.perfilPublicoOptIn || !p.verifiedAt || STATUS_SEM_PERFIL.includes(p.status)) return null;
  return { bytes: Buffer.from(foto.bytes), contentType: foto.contentType };
}
