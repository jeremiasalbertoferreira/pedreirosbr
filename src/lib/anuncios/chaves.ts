/**
 * Chaves de API do anunciante (fase 21). O segredo completo é mostrado UMA única vez na criação; só o hash
 * sha256 fica no banco. O prefixo público ("pbr_ads_" + 8 chars) identifica a chave sem revelar o segredo.
 * Autenticação por Bearer, com comparação do hash em TEMPO CONSTANTE. Até 5 chaves ativas por anunciante.
 *
 * Toda a regra da API (REST v1 e MCP) reaproveita as funções de serviço da fase 20; este módulo cuida só da
 * identidade/escopo/teto da chave. Escopos: "leitura" (ver) e "gestao" (criar/alterar/recarregar — inclui ler).
 */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { prisma } from "../db";

export type Escopo = "leitura" | "gestao";
export const ESCOPOS: readonly Escopo[] = ["leitura", "gestao"] as const;

export const PREFIXO_BASE = "pbr_ads_";
export const MAX_CHAVES_ATIVAS = 5;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface ChaveCriada {
  ok: true;
  segredo: string; // mostrado uma vez
  chave: { id: string; prefixo: string; nome: string; escopos: string[]; tetoGastoDiarioCentavos: number };
}
export interface ChaveErro {
  ok: false;
  erro: string;
}

/** Normaliza e valida a lista de escopos pedida. "gestao" sempre acompanha "leitura". */
function normalizarEscopos(escopos: unknown): Escopo[] | null {
  if (!Array.isArray(escopos) || escopos.length === 0) return null;
  const set = new Set<Escopo>();
  for (const e of escopos) {
    if (e !== "leitura" && e !== "gestao") return null;
    set.add(e);
  }
  if (set.has("gestao")) set.add("leitura");
  return [...set];
}

/**
 * Cria uma chave. Valida nome, escopos e teto; limita a 5 chaves ativas por anunciante. Devolve o segredo
 * completo UMA vez (nunca mais recuperável) e os metadados públicos. Teto deve ser inteiro positivo em centavos.
 */
export async function criarChaveApi(anuncianteId: string, entrada: { nome: string; escopos: unknown; tetoGastoDiarioCentavos: number }): Promise<ChaveCriada | ChaveErro> {
  const nome = (entrada.nome ?? "").trim();
  if (!nome || nome.length > 80) return { ok: false, erro: "nome_invalido" };
  const escopos = normalizarEscopos(entrada.escopos);
  if (!escopos) return { ok: false, erro: "escopo_invalido" };
  const teto = entrada.tetoGastoDiarioCentavos;
  if (!Number.isInteger(teto) || teto < 0 || teto > 100000000) return { ok: false, erro: "teto_invalido" };

  const anunciante = await prisma.anunciante.findUnique({ where: { id: anuncianteId } });
  if (!anunciante || anunciante.status !== "ATIVO") return { ok: false, erro: "anunciante_inativo" };
  const ativas = await prisma.anuncioChaveApi.count({ where: { anuncianteId, revogadaEm: null } });
  if (ativas >= MAX_CHAVES_ATIVAS) return { ok: false, erro: "limite_de_chaves" };

  const prefixo = PREFIXO_BASE + randomBytes(4).toString("hex"); // 8 chars visíveis
  const segredo = `${prefixo}_${randomBytes(16).toString("hex")}`; // 32 chars de segredo
  const chave = await prisma.anuncioChaveApi.create({ data: {
    anuncianteId, prefixo, hash: sha(segredo), nome, escopos, tetoGastoDiarioCentavos: teto,
  } });
  return { ok: true, segredo, chave: { id: chave.id, prefixo, nome, escopos, tetoGastoDiarioCentavos: teto } };
}

/** Chaves do anunciante para o painel (sem hash, sem segredo). */
export async function listarChaves(anuncianteId: string) {
  const rows = await prisma.anuncioChaveApi.findMany({ where: { anuncianteId }, orderBy: { createdAt: "desc" } });
  return rows.map((c) => ({
    id: c.id, prefixo: c.prefixo, nome: c.nome, escopos: c.escopos,
    tetoGastoDiarioCentavos: c.tetoGastoDiarioCentavos,
    ultimoUsoEm: c.ultimoUsoEm, revogadaEm: c.revogadaEm, createdAt: c.createdAt,
    ativa: c.revogadaEm === null,
  }));
}

/** Revoga uma chave do anunciante (idempotente). */
export async function revogarChave(anuncianteId: string, chaveId: string): Promise<{ ok: boolean }> {
  const r = await prisma.anuncioChaveApi.updateMany({ where: { id: chaveId, anuncianteId, revogadaEm: null }, data: { revogadaEm: new Date() } });
  return { ok: r.count > 0 };
}

export interface ChaveAutenticada {
  chaveId: string;
  anuncianteId: string;
  escopos: string[];
  tetoGastoDiarioCentavos: number;
  prefixo: string;
}

/** Extrai o Bearer do cabeçalho Authorization (ou null). */
export function bearerDoHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

/**
 * Autentica um Bearer. Procura pelo prefixo público, confere o hash em tempo constante, exige chave não
 * revogada e anunciante ATIVO. Atualiza ultimoUsoEm (best-effort). Devolve o contexto da chave ou null.
 */
export async function autenticarChave(bearer: string | null): Promise<ChaveAutenticada | null> {
  if (!bearer || bearer.length < PREFIXO_BASE.length + 9 || bearer.length > 200) return null;
  if (!bearer.startsWith(PREFIXO_BASE)) return null;
  const prefixo = bearer.slice(0, PREFIXO_BASE.length + 8);
  if (!/^pbr_ads_[a-f0-9]{8}$/.test(prefixo)) return null;
  const chave = await prisma.anuncioChaveApi.findUnique({ where: { prefixo }, include: { anunciante: true } });
  if (!chave) return null;
  const a = Buffer.from(sha(bearer));
  const b = Buffer.from(chave.hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  if (chave.revogadaEm) return null;
  if (chave.anunciante.status !== "ATIVO") return null;
  await prisma.anuncioChaveApi.update({ where: { id: chave.id }, data: { ultimoUsoEm: new Date() } }).catch(() => {});
  return {
    chaveId: chave.id, anuncianteId: chave.anuncianteId, escopos: chave.escopos,
    tetoGastoDiarioCentavos: chave.tetoGastoDiarioCentavos, prefixo: chave.prefixo,
  };
}

/** A chave tem o escopo pedido? ("gestao" inclui "leitura".) */
export function temEscopo(chave: { escopos: string[] }, escopo: Escopo): boolean {
  if (chave.escopos.includes(escopo)) return true;
  return escopo === "leitura" && chave.escopos.includes("gestao");
}
