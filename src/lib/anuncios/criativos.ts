/**
 * Criativos do anunciante (fase 20): texto nativo + logo opcional, com moderação automática (politica.ts).
 * Criar/editar; edição volta à moderação. Logo (PNG/JPG/WebP ≤ 300 KB) reprocessada em WebP como as fotos
 * de perfil (reaproveita processarImagem). EM_ANALISE de anunciante novo avisa o operador (sem PII além do
 * código). Reprovado nunca é servido (o servidor só considera status APROVADO).
 */
import { randomBytes } from "node:crypto";
import { prisma } from "../db";
import { normalizarWhatsApp } from "../public-request";
import { processarImagem } from "../perfil-publico/fotos";
import { avaliarCriativo, type Moderacao, type CriativoEntrada } from "./politica";

export const LOGO_MAX_ENTRADA_BYTES = 300 * 1024;

export interface EntradaCriativo {
  titulo: string;
  texto: string;
  chamada: string;
  destinoTipo: string;
  destinoUrl: string;
  logo?: Buffer | null;
}

export interface ResultadoCriativo {
  ok: boolean;
  erro?: string;
  criativoId?: string;
  status?: string;
  motivo?: string | null;
}

function gerarCodigo(): string {
  return randomBytes(6).toString("hex");
}

/** Processa o logo (se enviado). Devolve null se não houver; "erro" em caso de imagem inválida. */
async function processarLogo(logo: Buffer | null | undefined): Promise<{ bytes: Uint8Array<ArrayBuffer>; tamanho: number } | null | "erro"> {
  if (!logo || logo.length === 0) return null;
  if (logo.length > LOGO_MAX_ENTRADA_BYTES) return "erro";
  const r = await processarImagem(logo);
  if (!r.ok) return "erro";
  return { bytes: r.bytes, tamanho: r.tamanho };
}

async function moderar(anuncianteId: string, entrada: EntradaCriativo, temLogoNovo: boolean): Promise<Moderacao | null> {
  const anunciante = await prisma.anunciante.findUnique({ where: { id: anuncianteId } });
  if (!anunciante) return null;
  const ent: CriativoEntrada = {
    titulo: entrada.titulo, texto: entrada.texto, chamada: entrada.chamada,
    destinoTipo: entrada.destinoTipo, destinoUrl: entrada.destinoUrl,
    categoria: anunciante.categoria, nomeExibicao: anunciante.nomeExibicao, temLogoNovo,
  };
  return avaliarCriativo(ent);
}

/** Cria um criativo, aplicando a moderação automática. */
export async function criarCriativo(anuncianteId: string, entrada: EntradaCriativo): Promise<ResultadoCriativo> {
  const logo = await processarLogo(entrada.logo);
  if (logo === "erro") return { ok: false, erro: "logo_invalido" };
  const moderacao = await moderar(anuncianteId, entrada, !!logo);
  if (!moderacao) return { ok: false, erro: "anunciante_invalido" };
  const criativo = await prisma.anuncioCriativo.create({ data: {
    codigo: gerarCodigo(), anuncianteId, titulo: entrada.titulo.trim(), texto: entrada.texto.trim(),
    chamada: entrada.chamada, destinoTipo: entrada.destinoTipo, destinoUrl: entrada.destinoUrl.trim(),
    logo: logo ? logo.bytes : null, logoTamanho: logo ? logo.tamanho : null,
    status: moderacao.status, motivo: moderacao.motivo, checagens: moderacao.checagens,
    moderadoEm: new Date(), moderadoPor: "auto",
  } });
  if (moderacao.status === "EM_ANALISE") await avisarOperadorFila(anuncianteId, criativo.codigo);
  return { ok: true, criativoId: criativo.id, status: criativo.status, motivo: criativo.motivo };
}

/** Edita um criativo. Edição volta à moderação (re-avaliação automática; logo novo → EM_ANALISE). */
export async function editarCriativo(anuncianteId: string, criativoId: string, entrada: EntradaCriativo): Promise<ResultadoCriativo> {
  const atual = await prisma.anuncioCriativo.findFirst({ where: { id: criativoId, anuncianteId } });
  if (!atual) return { ok: false, erro: "criativo_invalido" };
  const temLogoNovo = entrada.logo != null && entrada.logo.length > 0;
  const logo = temLogoNovo ? await processarLogo(entrada.logo) : undefined;
  if (logo === "erro") return { ok: false, erro: "logo_invalido" };
  const moderacao = await moderar(anuncianteId, entrada, temLogoNovo || !!atual.logoTamanho);
  if (!moderacao) return { ok: false, erro: "anunciante_invalido" };
  await prisma.anuncioCriativo.update({ where: { id: criativoId }, data: {
    titulo: entrada.titulo.trim(), texto: entrada.texto.trim(), chamada: entrada.chamada,
    destinoTipo: entrada.destinoTipo, destinoUrl: entrada.destinoUrl.trim(),
    ...(logo ? { logo: logo.bytes, logoTamanho: logo.tamanho } : {}),
    status: moderacao.status, motivo: moderacao.motivo, checagens: moderacao.checagens,
    moderadoEm: new Date(), moderadoPor: "auto",
  } });
  if (moderacao.status === "EM_ANALISE") await avisarOperadorFila(anuncianteId, atual.codigo);
  return { ok: true, criativoId, status: moderacao.status, motivo: moderacao.motivo };
}

async function avisarOperadorFila(anuncianteId: string, codigoCriativo: string): Promise<void> {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  const anunciante = await prisma.anunciante.findUnique({ where: { id: anuncianteId }, select: { codigo: true } });
  await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: `anuncio-criativo-fila:${codigoCriativo}`, recipient: operador, kind: "TEXT",
    payload: { text: `PedreirosBR — operador: criativo ${codigoCriativo} do anunciante ${anunciante?.codigo ?? "?"} aguarda moderação. Confira no painel do operador.` },
  }] }).catch(() => {});
}

/** Operador: aprova um criativo (fila EM_ANALISE). */
export async function aprovarCriativoOperador(criativoId: string): Promise<{ ok: boolean }> {
  const r = await prisma.anuncioCriativo.updateMany({ where: { id: criativoId, status: "EM_ANALISE" }, data: { status: "APROVADO", motivo: null, moderadoEm: new Date(), moderadoPor: "operador" } });
  return { ok: r.count > 0 };
}

/** Operador: reprova um criativo com motivo e PAUSA as campanhas que o usam (não têm o que servir). */
export async function reprovarCriativoOperador(criativoId: string, motivo: string): Promise<{ ok: boolean }> {
  const r = await prisma.anuncioCriativo.update({ where: { id: criativoId }, data: { status: "REPROVADO", motivo: motivo.slice(0, 300), moderadoEm: new Date(), moderadoPor: "operador" } }).catch(() => null);
  if (r) await prisma.anuncioCampanha.updateMany({ where: { criativoId, status: { in: ["ATIVA", "SEM_SALDO"] } }, data: { status: "PAUSADA" } });
  return { ok: !!r };
}
