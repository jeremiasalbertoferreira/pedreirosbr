/**
 * Portfólio de fotos do perfil público (fase 2).
 *
 * As fotos são guardadas no PRÓPRIO Postgres (tabela ProfilePhoto), já processadas: WebP, no máximo
 * 1600 px no lado maior, ~400 KB, SEM metadados (EXIF/GPS). O ciclo de vida:
 *   AGUARDANDO_ACEITE → (SIM) → PENDENTE → (operador) → APROVADA | REMOVIDA
 * Imagem de WhatsApp com legenda FOTO já entra PENDENTE (aceite explícito); sem legenda fica
 * AGUARDANDO_ACEITE até o pedreiro responder SIM (expira em 24 h). Upload pela página entra PENDENTE
 * (a licença é marcada no formulário). Só APROVADA aparece na página pública.
 *
 * Limites (decisão do dono): até 8 fotos publicadas por profissional; entrada até 6 MB.
 */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import sharp, { type OutputInfo } from "sharp";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { SITE_URL } from "../../oficios";
import { normalizarWhatsApp } from "../public-request";
import { portfolioAtivo } from "./config";
import { STATUS_SEM_PERFIL } from "./dados";

export const MAX_FOTOS_PUBLICADAS = 8;
export const MAX_ENTRADA_BYTES = 6 * 1024 * 1024; // 6 MB na entrada
export const MAX_SAIDA_BYTES = 400 * 1024; // ~400 KB na saída
export const MAX_LADO = 1600; // px no lado maior
const LADOS_TENTATIVA = [1600, 1280, 1024, 800, 640]; // reduz dimensão se não couber em 400 KB
const QUALIDADE_INICIAL = 82;
const QUALIDADE_MINIMA = 40;
export const ACEITE_VALIDADE_MS = 24 * 60 * 60 * 1000; // AGUARDANDO_ACEITE expira em 24 h
const PREVIEW_VALIDADE_MS = 72 * 60 * 60 * 1000; // prévia ao operador vale 72 h
export const MAX_AGUARDANDO_ACEITE = 2; // imagens sem aceite por profissional (evita acúmulo no banco)
/** Versão da declaração de licença aceita ao publicar uma foto. Muda quando o texto da declaração muda. */
export const DECLARACAO_VERSAO = "2026-12-08";
const LOCK_NAMESPACE = 727412; // namespace do advisory lock por profissional (fotos)

/**
 * Só estes formatos são aceitos. HEIC/HEIF e AVIF (ambos relatados como "heif" pelo sharp) ficam de fora:
 * o libvips do build não traz o decodificador HEVC, então não dá para garantir a decodificação. O WhatsApp
 * normalmente já entrega a imagem como JPEG.
 */
const FORMATOS_ACEITOS = ["jpeg", "png", "webp"];

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type MotivoRecusa = "desligado" | "limite" | "codigo" | "vazia" | "muito_grande" | "ilegivel" | "formato_invalido";
export type ResultadoProcessamento =
  | { ok: true; bytes: Uint8Array<ArrayBuffer>; contentType: "image/webp"; largura: number; altura: number; tamanho: number }
  | { ok: false; motivo: "vazia" | "muito_grande" | "ilegivel" | "formato_invalido" };

/**
 * Processa uma imagem de entrada para o formato de publicação. Rejeita o que não for JPEG/PNG/WebP/HEIC
 * decodificável, AVIF (heif/av1) ou passar de 6 MB. Respeita a orientação EXIF (rotate()) ANTES de
 * descartar os metadados; a saída WebP não carrega EXIF nem GPS (não chamamos withMetadata). Reduz a
 * qualidade e, se preciso, as dimensões até caber em ~400 KB; se ainda não couber, RECUSA.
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
  // HEIC/HEIF e AVIF chegam como "heif" e não entram na lista: recusados (sem decodificador HEVC no build).
  if (!formato || !FORMATOS_ACEITOS.includes(formato)) return { ok: false, motivo: "formato_invalido" };

  try {
    for (const lado of LADOS_TENTATIVA) {
      let qualidade = QUALIDADE_INICIAL;
      let saida: { data: Buffer; info: OutputInfo } | null = null;
      for (;;) {
        saida = await sharp(input, { limitInputPixels: 50_000_000 })
          .rotate() // respeita a orientação EXIF antes de a imagem ser achatada em WebP
          .resize({ width: lado, height: lado, fit: "inside", withoutEnlargement: true })
          .webp({ quality: qualidade, effort: 4 })
          .toBuffer({ resolveWithObject: true });
        if (saida.data.length <= MAX_SAIDA_BYTES || qualidade <= QUALIDADE_MINIMA) break;
        qualidade -= 12;
        if (qualidade < QUALIDADE_MINIMA) qualidade = QUALIDADE_MINIMA;
      }
      if (saida.data.length <= MAX_SAIDA_BYTES) {
        return {
          ok: true,
          bytes: Uint8Array.from(saida.data),
          contentType: "image/webp",
          largura: saida.info.width,
          altura: saida.info.height,
          tamanho: saida.data.length,
        };
      }
      // Ainda grande demais nesta dimensão: tenta um lado menor.
    }
  } catch {
    return { ok: false, motivo: "ilegivel" };
  }
  // Nem no menor tamanho coube em ~400 KB: recusa (melhor do que servir uma imagem pesada demais).
  return { ok: false, motivo: "muito_grande" };
}

const COD_ALFABETO = "abcdefghjkmnpqrstuvwxyz23456789"; // sem 0/o/1/l/i, para ditar por telefone

/** Código curto aleatório da foto, usado na moderação e na URL da imagem. Nunca é o id interno. */
export function gerarCodigoFoto(): string {
  return Array.from(randomBytes(6), (b) => COD_ALFABETO[b % COD_ALFABETO.length]).join("");
}

/** Fotos que contam para o limite de 8: pendentes + aprovadas (aguardando aceite e removidas não contam). */
export async function contarFotosPublicadas(professionalId: string): Promise<number> {
  return prisma.profilePhoto.count({ where: { professionalId, status: { in: ["PENDENTE", "APROVADA"] } } });
}

export type MotivoRecusaExtra = MotivoRecusa | "aguardando_cheio";
export type ResultadoAdicao =
  | { ok: true; codigo: string; status: "PENDENTE" | "AGUARDANDO_ACEITE"; jaExistia?: boolean }
  | { ok: false; motivo: MotivoRecusaExtra };

/** Serializa, por profissional, as decisões de limite/gravação (evita ultrapassar o teto em concorrência). */
async function travarProfissional(tx: Prisma.TransactionClient, professionalId: string): Promise<void> {
  // Chave bigint = namespace (bits altos) + hashtext do id (int4 nos bits baixos), via forma de 1 argumento.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock((${LOCK_NAMESPACE}::bigint << 32) | (hashtext(${professionalId})::bigint & x'ffffffff'::bigint))`;
}

/** Enfileira (na mesma transação) o aviso ao operador, com link de prévia privada da foto. */
async function enfileirarAvisoFoto(tx: Prisma.TransactionClient, codigo: string, token: string): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const previewUrl = `${SITE_URL}/pedreiro/foto-previa/${codigo}?t=${token}`;
  await tx.outboundMessage.createMany({
    skipDuplicates: true,
    data: [{ key: `alert-foto:${codigo}`, recipient: operador, kind: "ALERT_FOTO", payload: { codigo, previewUrl } }],
  });
}

/**
 * Grava uma foto. Tudo em UMA transação (limite de 8, foto, auditoria e, quando já vai à moderação,
 * o token de prévia e o aviso ao operador). Idempotente pelo id da mensagem da Meta (mensagemId único):
 * um retry do webhook devolve a mesma foto, sem duplicar nem reavisar.
 *
 * `exigeAceite=true` grava AGUARDANDO_ACEITE (licença ainda não declarada; não conta no limite nem
 * avisa o operador). `exigeAceite=false` grava PENDENTE com a licença aceita e aciona a moderação.
 */
export async function registrarFoto(
  professionalId: string,
  input: Buffer,
  opts: { origem: "whatsapp" | "upload"; mensagemId?: string; exigeAceite?: boolean; licencaOrigem?: "legenda" | "web" },
): Promise<ResultadoAdicao> {
  if (!portfolioAtivo()) return { ok: false, motivo: "desligado" };
  if (opts.mensagemId) {
    const existente = await prisma.profilePhoto.findUnique({ where: { mensagemId: opts.mensagemId }, select: { codigo: true, status: true } });
    if (existente) return { ok: true, codigo: existente.codigo, status: existente.status === "AGUARDANDO_ACEITE" ? "AGUARDANDO_ACEITE" : "PENDENTE", jaExistia: true };
  }
  const proc = await processarImagem(input);
  if (!proc.ok) return { ok: false, motivo: proc.motivo };
  const exigeAceite = !!opts.exigeAceite;

  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const codigo = gerarCodigoFoto();
    const token = exigeAceite ? null : randomBytes(24).toString("hex");
    try {
      const res = await prisma.$transaction(async (tx) => {
        // Lock por profissional: a contagem e a gravação ficam serializadas (teto não é ultrapassado).
        await travarProfissional(tx, professionalId);
        if (exigeAceite) {
          const aguardando = await tx.profilePhoto.count({ where: { professionalId, status: "AGUARDANDO_ACEITE" } });
          if (aguardando >= MAX_AGUARDANDO_ACEITE) return { aguardandoCheio: true as const };
        }
        const publicadas = await tx.profilePhoto.count({ where: { professionalId, status: { in: ["PENDENTE", "APROVADA"] } } });
        if (!exigeAceite && publicadas >= MAX_FOTOS_PUBLICADAS) return { limite: true as const };
        await tx.profilePhoto.create({
          data: {
            professionalId, codigo, mensagemId: opts.mensagemId ?? null,
            status: exigeAceite ? "AGUARDANDO_ACEITE" : "PENDENTE",
            bytes: proc.bytes, contentType: proc.contentType, largura: proc.largura, altura: proc.altura,
            tamanhoBytes: proc.tamanho, ordem: publicadas, origem: opts.origem,
            licencaAceitaEm: exigeAceite ? null : new Date(),
            licencaVersao: exigeAceite ? null : DECLARACAO_VERSAO,
            licencaOrigem: exigeAceite ? null : (opts.licencaOrigem ?? (opts.origem === "upload" ? "web" : "legenda")),
            previewTokenHash: token ? sha(token) : null,
            previewTokenExpiraEm: token ? new Date(Date.now() + PREVIEW_VALIDADE_MS) : null,
          },
        });
        await tx.photoModerationLog.create({ data: { photoCodigo: codigo, professionalId, acao: exigeAceite ? "AGUARDANDO_ACEITE" : "ENVIADA", ator: "pedreiro" } });
        if (!exigeAceite && token) await enfileirarAvisoFoto(tx, codigo, token);
        return { ok: true as const };
      });
      if ("aguardandoCheio" in res) return { ok: false, motivo: "aguardando_cheio" };
      if ("limite" in res) return { ok: false, motivo: "limite" };
      return { ok: true, codigo, status: exigeAceite ? "AGUARDANDO_ACEITE" : "PENDENTE" };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        // Colisão: pode ser o código aleatório OU o mensagemId (retry concorrente da Meta).
        if (opts.mensagemId) {
          const existente = await prisma.profilePhoto.findUnique({ where: { mensagemId: opts.mensagemId }, select: { codigo: true, status: true } });
          if (existente) return { ok: true, codigo: existente.codigo, status: existente.status === "AGUARDANDO_ACEITE" ? "AGUARDANDO_ACEITE" : "PENDENTE", jaExistia: true };
        }
        continue; // colisão do código: tenta outro
      }
      throw e;
    }
  }
  return { ok: false, motivo: "codigo" };
}

/** Upload pela página de edição: a licença já foi marcada no formulário, então entra PENDENTE. */
export async function adicionarFotoPendente(professionalId: string, input: Buffer, origem: "whatsapp" | "upload"): Promise<ResultadoAdicao> {
  return registrarFoto(professionalId, input, { origem, exigeAceite: false });
}

/**
 * O pedreiro respondeu SIM à declaração: promove uma imagem AGUARDANDO_ACEITE (dentro de 24 h) para
 * PENDENTE, registra o aceite, gera a prévia e avisa o operador — tudo em transação. O aceite é
 * VINCULADO: com `codigo`, promove exatamente aquela foto; sem código, só promove se houver exatamente
 * uma aguardando (senão devolve "ambiguo" e pede o código). A promoção é condicionada ao estado/prazo
 * na própria escrita (updateMany com where de status e data).
 */
export async function aceitarLicencaFoto(
  professionalId: string,
  codigo?: string,
): Promise<{ ok: boolean; codigo?: string; motivo?: MotivoRecusa | "nenhuma" | "ambiguo" }> {
  if (!portfolioAtivo()) return { ok: false, motivo: "desligado" };
  const limite24h = new Date(Date.now() - ACEITE_VALIDADE_MS);
  const baseWhere = { professionalId, status: "AGUARDANDO_ACEITE", criadaEm: { gte: limite24h } } as const;

  let alvo: { id: string; codigo: string } | null;
  if (codigo) {
    alvo = await prisma.profilePhoto.findFirst({ where: { ...baseWhere, codigo }, select: { id: true, codigo: true } });
    if (!alvo) return { ok: false, motivo: "nenhuma" };
  } else {
    const aguardando = await prisma.profilePhoto.findMany({ where: baseWhere, orderBy: { criadaEm: "desc" }, select: { id: true, codigo: true }, take: 2 });
    if (aguardando.length === 0) return { ok: false, motivo: "nenhuma" };
    if (aguardando.length > 1) return { ok: false, motivo: "ambiguo" };
    alvo = aguardando[0];
  }

  const token = randomBytes(24).toString("hex");
  const res = await prisma.$transaction(async (tx) => {
    await travarProfissional(tx, professionalId);
    const publicadas = await tx.profilePhoto.count({ where: { professionalId, status: { in: ["PENDENTE", "APROVADA"] } } });
    if (publicadas >= MAX_FOTOS_PUBLICADAS) return { limite: true as const };
    // Condiciona a promoção ao estado E ao prazo no momento da escrita.
    const upd = await tx.profilePhoto.updateMany({
      where: { id: alvo!.id, status: "AGUARDANDO_ACEITE", criadaEm: { gte: limite24h } },
      data: {
        status: "PENDENTE", licencaAceitaEm: new Date(), licencaVersao: DECLARACAO_VERSAO, licencaOrigem: "sim", ordem: publicadas,
        previewTokenHash: sha(token), previewTokenExpiraEm: new Date(Date.now() + PREVIEW_VALIDADE_MS),
      },
    });
    if (!upd.count) return { jaFeito: true as const };
    await tx.photoModerationLog.create({ data: { photoCodigo: alvo!.codigo, professionalId, acao: "ENVIADA", ator: "pedreiro" } });
    await enfileirarAvisoFoto(tx, alvo!.codigo, token);
    return { ok: true as const };
  });
  if ("limite" in res) return { ok: false, motivo: "limite" };
  if ("jaFeito" in res) return { ok: false, motivo: "nenhuma" };
  return { ok: true, codigo: alvo!.codigo };
}

/** Aprova uma foto pendente (só o operador chama). Idempotente; foto + log na mesma transação. */
export async function aprovarFoto(codigo: string, ator = "operador"): Promise<{ ok: boolean; professionalId?: string; jaAprovada?: boolean }> {
  return prisma.$transaction(async (tx) => {
    const foto = await tx.profilePhoto.findUnique({ where: { codigo }, select: { status: true, professionalId: true } });
    if (!foto || foto.status === "REMOVIDA" || foto.status === "AGUARDANDO_ACEITE") return { ok: false };
    if (foto.status === "APROVADA") return { ok: true, professionalId: foto.professionalId, jaAprovada: true };
    const r = await tx.profilePhoto.updateMany({ where: { codigo, status: "PENDENTE" }, data: { status: "APROVADA", moderadaEm: new Date(), moderadaPor: ator } });
    if (r.count) await tx.photoModerationLog.create({ data: { photoCodigo: codigo, professionalId: foto.professionalId, acao: "APROVADA", ator } });
    return { ok: true, professionalId: foto.professionalId };
  });
}

/**
 * Remove (despublica) uma foto, inclusive já aprovada. Com professionalId, só remove foto daquele
 * profissional (o próprio pedreiro). APAGA os bytes da imagem (campo zerado) — inclusive de fotos
 * rejeitadas por conter dados pessoais — e preserva o registro de moderação. Foto + log na mesma
 * transação. (Cópias de segurança diárias ainda podem conter a imagem por até 7 dias; ver docs.)
 */
export async function removerFoto(codigo: string, opts: { professionalId?: string; ator: string }): Promise<{ ok: boolean; professionalId?: string }> {
  return prisma.$transaction(async (tx) => {
    const where = opts.professionalId ? { codigo, professionalId: opts.professionalId } : { codigo };
    const foto = await tx.profilePhoto.findFirst({ where, select: { id: true, status: true, professionalId: true } });
    if (!foto || foto.status === "REMOVIDA") return { ok: false };
    await tx.profilePhoto.update({
      where: { id: foto.id },
      data: {
        status: "REMOVIDA", moderadaEm: new Date(), moderadaPor: opts.ator,
        bytes: new Uint8Array(0), tamanhoBytes: 0, // descarta os bytes; a linha fica só para auditoria
        previewTokenHash: null, previewTokenExpiraEm: null,
      },
    });
    await tx.photoModerationLog.create({ data: { photoCodigo: codigo, professionalId: foto.professionalId, acao: "REMOVIDA", ator: opts.ator } });
    return { ok: true, professionalId: foto.professionalId };
  });
}

/**
 * APAGAR PERFIL (fase 8): despublica e apaga TUDO do perfil numa ÚNICA transação, sob a mesma trava por
 * profissional dos uploads (travarProfissional) — assim um upload concorrente não escapa da limpeza. Marca
 * cada foto REMOVIDA e descarta os bytes (mantendo a auditoria), zera apresentação/serviços/ofícios/
 * disponibilidade/opt-ins e invalida os links de prévia já emitidos. Devolve quantas fotos foram apagadas.
 * (Cópias de segurança diárias ainda podem conter a imagem por até 7 dias; ver docs.)
 */
export async function apagarPerfilCompleto(professionalId: string, whatsapp: string, ator = "pedreiro"): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await travarProfissional(tx, professionalId);
    const fotos = await tx.profilePhoto.findMany({
      where: { professionalId, status: { not: "REMOVIDA" } },
      select: { id: true, codigo: true },
    });
    for (const f of fotos) {
      await tx.profilePhoto.update({
        where: { id: f.id },
        data: {
          status: "REMOVIDA", moderadaEm: new Date(), moderadaPor: ator,
          bytes: new Uint8Array(0), tamanhoBytes: 0,
          previewTokenHash: null, previewTokenExpiraEm: null,
        },
      });
      await tx.photoModerationLog.create({ data: { photoCodigo: f.codigo, professionalId, acao: "REMOVIDA", ator } });
    }
    await tx.professional.update({
      where: { id: professionalId },
      data: {
        perfilPublicoOptIn: false, perfilPublicoOptInEm: null,
        perfilBio: null, perfilServicos: [], perfilOficios: [], perfilWhatsappPublico: false,
        disponivelAPartirDe: null, diasAtendimento: [], disponibilidadeAtualizadaEm: null,
      },
    });
    // Invalida os links de prévia já emitidos (o rascunho deixou de existir).
    await tx.verificationRequest.deleteMany({ where: { kind: "PERFIL_PREVIEW", whatsapp } });
    return fotos.length;
  });
}

export type FotoGaleria = { codigo: string; largura: number; altura: number };

/** Fotos APROVADAS para a galeria pública, em ordem. Vazio se o portfólio estiver desligado. */
export async function listarFotosAprovadas(professionalId: string): Promise<FotoGaleria[]> {
  if (!portfolioAtivo()) return [];
  return prisma.profilePhoto.findMany({
    where: { professionalId, status: "APROVADA" },
    select: { codigo: true, largura: true, altura: true },
    orderBy: [{ ordem: "asc" }, { criadaEm: "asc" }],
    take: MAX_FOTOS_PUBLICADAS,
  });
}

export type FotoEdicao = { codigo: string; status: string; largura: number; altura: number };

/** Fotos do pedreiro para a tela de edição: pendentes e aprovadas (não removidas), com o status. */
export async function listarFotosDoPerfil(professionalId: string): Promise<FotoEdicao[]> {
  return prisma.profilePhoto.findMany({
    where: { professionalId, status: { in: ["PENDENTE", "APROVADA"] } },
    select: { codigo: true, status: true, largura: true, altura: true },
    orderBy: [{ ordem: "asc" }, { criadaEm: "asc" }],
    take: MAX_FOTOS_PUBLICADAS,
  });
}

/**
 * Bytes de uma foto para servir pela rota PÚBLICA. Só devolve se o portfólio está ativo, o perfil
 * está publicado e ativo, o slug bate e a foto está APROVADA. Em qualquer outro caso devolve null (404).
 */
export async function buscarFotoParaServir(slug: string, codigo: string): Promise<{ bytes: Buffer; contentType: string; etag: string } | null> {
  if (!portfolioAtivo()) return null;
  const foto = await prisma.profilePhoto.findUnique({
    where: { codigo },
    select: {
      status: true, bytes: true, contentType: true, ordem: true, professionalId: true, updatedAt: true,
      professional: { select: { slug: true, perfilPublicoOptIn: true, verifiedAt: true, status: true } },
    },
  });
  if (!foto || foto.status !== "APROVADA") return null;
  const p = foto.professional;
  if (!p || p.slug !== slug || !p.perfilPublicoOptIn || !p.verifiedAt || STATUS_SEM_PERFIL.includes(p.status)) return null;
  // Defesa adicional ao teto: só serve se a foto está entre as MAX_FOTOS_PUBLICADAS aprovadas mais antigas.
  const posicao = await prisma.profilePhoto.count({ where: { professionalId: foto.professionalId, status: "APROVADA", ordem: { lt: foto.ordem } } });
  if (posicao >= MAX_FOTOS_PUBLICADAS) return null;
  const etag = `"${sha(`${codigo}:${foto.updatedAt.getTime()}:${foto.bytes.length}`).slice(0, 32)}"`;
  return { bytes: Buffer.from(foto.bytes), contentType: foto.contentType, etag };
}

/**
 * Bytes de uma foto APROVADA de um profissional para a PRÉVIA PRIVADA do próprio pedreiro (fase 8).
 * Diferente de `buscarFotoParaServir`, NÃO exige o perfil publicado: o rascunho mostra as fotos que já
 * foram aprovadas. A autorização vem da rota, que valida o token da prévia e passa o professionalId.
 */
export async function buscarFotoPreviaPerfil(professionalId: string, codigo: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!portfolioAtivo()) return null;
  const foto = await prisma.profilePhoto.findUnique({
    where: { codigo },
    select: { status: true, bytes: true, contentType: true, professionalId: true },
  });
  if (!foto || foto.status !== "APROVADA" || foto.professionalId !== professionalId) return null;
  return { bytes: Buffer.from(foto.bytes), contentType: foto.contentType };
}

/**
 * Reaping das imagens AGUARDANDO_ACEITE vencidas (mais de 24 h sem o SIM): apaga os bytes do banco
 * e registra EXPIRADA na auditoria. Chamado pelo worker interno. Devolve quantas foram removidas.
 */
export async function limparAguardandoExpiradas(): Promise<number> {
  const limite = new Date(Date.now() - ACEITE_VALIDADE_MS);
  return prisma.$transaction(async (tx) => {
    // Apaga condicionado ao estado E ao prazo na própria escrita, e devolve as linhas EFETIVAMENTE
    // removidas (RETURNING). Assim um aceite que acabou de promover a foto (status != AGUARDANDO_ACEITE)
    // não é apagado nem gera auditoria de expiração.
    const removidas = await tx.$queryRaw<{ codigo: string; professionalId: string }[]>`
      DELETE FROM "ProfilePhoto"
      WHERE "status" = 'AGUARDANDO_ACEITE' AND "criadaEm" < ${limite}
      RETURNING "codigo", "professionalId"
    `;
    if (!removidas.length) return 0;
    await tx.photoModerationLog.createMany({
      data: removidas.map((f) => ({ photoCodigo: f.codigo, professionalId: f.professionalId, acao: "EXPIRADA", ator: "sistema" })),
    });
    return removidas.length;
  });
}

/**
 * Bytes de uma foto para a PRÉVIA PRIVADA do operador (antes de aprovar). Exige o token da prévia
 * (só o hash fica no banco) dentro da validade. Serve independentemente do status de publicação —
 * é como o operador vê uma foto PENDENTE para decidir. Nunca é indexável nem cacheável (ver a rota).
 */
export async function buscarFotoPrevia(codigo: string, token: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!portfolioAtivo()) return null;
  if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return null;
  const foto = await prisma.profilePhoto.findUnique({
    where: { codigo },
    select: { bytes: true, contentType: true, status: true, previewTokenHash: true, previewTokenExpiraEm: true },
  });
  if (!foto || foto.status === "REMOVIDA" || !foto.previewTokenHash || !foto.previewTokenExpiraEm) return null;
  if (foto.previewTokenExpiraEm <= new Date()) return null;
  const a = Buffer.from(sha(token), "hex");
  const b = Buffer.from(foto.previewTokenHash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { bytes: Buffer.from(foto.bytes), contentType: foto.contentType };
}
