/**
 * Decisão ÚNICA de indexação das páginas /pedreiro-em/[cidade] e do sitemap (fase 13). Substitui as
 * listas manuais: quem decide é a função indexavel() (src/lib/celulas/indexavel.ts), medida de dados
 * reais em runtime, com cache curto. As variáveis antigas continuam valendo como OVERRIDE documentado:
 *
 *   SEO_INDEX_CIDADES_SEMPRE  — slugs que SEMPRE indexam (vence tudo). Útil para cidades de lançamento.
 *   SEO_NOINDEX_CIDADES=lista + SEO_NOINDEX_CIDADES_LISTA — slugs que recebem noindex forçado por env.
 *   (o modo "sem-conteudo" legado deixa de decidir indexação; só a lista ainda força noindex.)
 *
 * Disjuntor do operador, sem redeploy: SystemState `seo:noindex_forcado` (lista de slugs) tira cidades do
 * índice ao vivo. Ver docs/SEO_CELULAS.md e /api/internal/operations (ação "seo_noindex_forcado").
 *
 * Fail-safe: erro/timeout ao medir os sinais NÃO desindexa — as cidades sem override seguem indexadas.
 * Banco com zero atividade (lançamento, restore) deixa as cidades sem sinal como noindex (anti-doorway),
 * por isso o operador usa SEO_INDEX_CIDADES_SEMPRE para abrir as cidades de lançamento.
 */
import type { PrismaClient } from "@prisma/client";
import { CIDADES, getCidade, type CidadeData } from "../data/cidades";
import { getSinapi } from "../data/sinapi";
import { getOficioAtivo } from "../../oficios";
import { FILTRO_PERFIL_PUBLICO } from "../perfil-publico/dados";
import { perfilPublicoHabilitado } from "../perfil-publico/config";
import { lerCriteriosIndexacao } from "../celulas/config";
import { indexavel, type SinaisIndexacao } from "../celulas/indexavel";
import { lerConfigNoindex } from "./noindex-cidades";

type Env = Record<string, string | undefined>;

export const NOINDEX_FORCADO_KEY = "seo:noindex_forcado";

/** Sinais de indexação por cidade (contagens cruas; conteúdo/população vêm dos dados estáticos). */
export type SinaisIndexPorCidade = Map<string, { perfisPublicados: number; calculosJanela: number; consentidosJanela: number }>;
export type ColetorIndexacao = (slugs: string[], oficio: string) => Promise<SinaisIndexPorCidade>;

export interface OpcoesIndexacao {
  env?: Env;
  oficio?: string;
  /** Injeção para teste: coletor de sinais. Quando presente, o cache é ignorado. */
  coletor?: ColetorIndexacao;
  /** Injeção para teste: lista de noindex forçado (disjuntor). Quando presente, o cache é ignorado. */
  forcado?: Set<string>;
  timeoutMs?: number;
}

export const TIMEOUT_SINAIS_MS = 10_000;

function comTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`sinais passaram de ${ms} ms`)), ms); });
  return Promise.race([p, limite]).finally(() => clearTimeout(timer));
}

/** (d) conteúdo local próprio: há preço de referência da UF (SINAPI) e a cidade tem dado próprio (população). */
function conteudoLocalProprio(c: CidadeData): boolean {
  return !!getSinapi(c.uf) && c.populacao > 0;
}

/** Coletor padrão: lê o Prisma. Perfis publicados do ofício + cálculos/consentidos na janela. */
export const coletorIndexacaoPrisma: ColetorIndexacao = async (slugs, oficio) => {
  const { prisma } = await import("../db");
  const cfg = lerCriteriosIndexacao();
  const dia = 86400000;
  const desdeCalc = new Date(Date.now() - cfg.calculosDias * dia);
  const desdeCons = new Date(Date.now() - cfg.consentidosDias * dia);
  const pedidas = new Set(slugs);
  // Critério (a) só conta perfis publicados se o recurso de perfil público estiver LIGADO na instância —
  // com ele desligado, nenhum perfil aparece na página, então não deve somar critério de indexação.
  const perfilLigado = perfilPublicoHabilitado();
  const [publicados, calcs, cons] = await Promise.all([
    perfilLigado
      ? prisma.professional.groupBy({ by: ["territorySlug"], where: { ...FILTRO_PERFIL_PUBLICO, oficio }, _count: { _all: true } })
      : Promise.resolve([] as { territorySlug: string; _count: { _all: number } }[]),
    prisma.evento.groupBy({ by: ["territorySlug"], where: { oficio, tipo: "calculo_concluido", createdAt: { gte: desdeCalc } }, _count: { _all: true } }),
    prisma.evento.groupBy({ by: ["territorySlug"], where: { oficio, tipo: "pedido_consentido", createdAt: { gte: desdeCons } }, _count: { _all: true } }),
  ]);
  const mapa: SinaisIndexPorCidade = new Map();
  const garantir = (slug: string | null) => {
    if (!slug || !pedidas.has(slug)) return null;
    let v = mapa.get(slug);
    if (!v) { v = { perfisPublicados: 0, calculosJanela: 0, consentidosJanela: 0 }; mapa.set(slug, v); }
    return v;
  };
  for (const r of publicados) { const v = garantir(r.territorySlug); if (v) v.perfisPublicados = r._count._all; }
  for (const r of calcs) { const v = garantir(r.territorySlug); if (v) v.calculosJanela = r._count._all; }
  for (const r of cons) { const v = garantir(r.territorySlug); if (v) v.consentidosJanela = r._count._all; }
  return mapa;
};

// Último valor BOM do disjuntor e da decisão completa, para falhar FECHADO (sem reindexar remoções de
// emergência) quando o banco cai no meio de uma consulta.
let ultimoForcadoBom: Set<string> | null = null;
let ultimaDecisaoBoa: Set<string> | null = null;

/**
 * Lê o disjuntor `seo:noindex_forcado` (lista de slugs) do SystemState. Em ERRO, devolve o ÚLTIMO valor bom
 * conhecido (fail-closed): uma remoção de emergência não some só porque o banco oscilou. Sem valor prévio,
 * devolve vazio — e aí o override por env (SEO_NOINDEX_CIDADES=lista), imune a banco, é o fallback oficial.
 */
async function lerForcadoDoBanco(): Promise<Set<string>> {
  try {
    const { prisma } = await import("../db");
    const row = await prisma.systemState.findUnique({ where: { key: NOINDEX_FORCADO_KEY } });
    const set = parseLista(row?.value);
    ultimoForcadoBom = set;
    return set;
  } catch {
    return ultimoForcadoBom ?? new Set();
  }
}

type DbLike = Pick<PrismaClient, "systemState">;

/** Estado atual do disjuntor SEO (lista de slugs em noindex forçado), para diagnóstico do operador. */
export async function estadoNoindexForcado(db: DbLike): Promise<string[]> {
  const row = await db.systemState.findUnique({ where: { key: NOINDEX_FORCADO_KEY } });
  return [...parseLista(row?.value)].sort();
}

/**
 * Define a lista de noindex forçado (disjuntor do operador). Guarda só slugs de cidade válidos, como JSON.
 * Limpa o cache curto para valer já. Devolve a lista normalizada efetivamente gravada.
 */
export async function definirNoindexForcado(db: DbLike, slugs: string[], por: string): Promise<string[]> {
  const normal = [...parseLista(JSON.stringify(slugs))].sort();
  const value = JSON.stringify({ slugs: normal, por: por.slice(0, 80), em: new Date().toISOString() });
  await db.systemState.upsert({ where: { key: NOINDEX_FORCADO_KEY }, create: { key: NOINDEX_FORCADO_KEY, value }, update: { value } });
  _limparCacheIndexacao();
  return normal;
}

/**
 * Aceita JSON (array `["a","b"]` ou objeto `{"slugs":[...]}`) ou lista separada por vírgula; normaliza
 * para slugs de cidade existentes.
 */
export function parseLista(valor: string | null | undefined): Set<string> {
  if (!valor) return new Set();
  let itens: string[] = [];
  try {
    const j = JSON.parse(valor);
    if (Array.isArray(j)) itens = j.map((x) => String(x));
    else if (j && typeof j === "object" && Array.isArray(j.slugs)) itens = j.slugs.map((x: unknown) => String(x));
  } catch {
    itens = valor.split(",");
  }
  const validos = new Set(CIDADES.map((c) => c.slug));
  return new Set(itens.map((s) => s.trim().toLowerCase()).filter((s) => s && validos.has(s)));
}

/** Núcleo: devolve o conjunto de slugs (entre os informados) que DEVEM ser indexados. */
async function calcularIndexaveis(slugs: string[], opts: OpcoesIndexacao): Promise<Set<string>> {
  const env = opts.env ?? process.env;
  const oficio = opts.oficio ?? getOficioAtivo().slug;
  const { modo, lista, sempre } = lerConfigNoindex(env);
  const forcado = opts.forcado ?? (await lerForcadoDoBanco());
  const cfg = lerCriteriosIndexacao(env);

  const indexaveis = new Set<string>();
  const precisaSinais: CidadeData[] = [];
  for (const slug of slugs) {
    const c = getCidade(slug);
    if (!c) continue;
    // Precedência: o DISJUNTOR do operador (noindex de emergência) vence tudo, inclusive SEMPRE.
    if (forcado.has(slug)) continue; // disjuntor do operador: noindex
    if (sempre.has(slug)) { indexaveis.add(slug); continue; } // override: sempre indexa
    if (modo !== "off" && lista.has(slug)) continue; // override por env: noindex
    precisaSinais.push(c);
  }
  if (precisaSinais.length === 0) return indexaveis;

  const coletor = opts.coletor ?? coletorIndexacaoPrisma;
  try {
    const sinais = await comTimeout(
      Promise.resolve().then(() => coletor(precisaSinais.map((c) => c.slug), oficio)),
      opts.timeoutMs ?? TIMEOUT_SINAIS_MS,
    );
    for (const c of precisaSinais) {
      const s = sinais.get(c.slug) ?? { perfisPublicados: 0, calculosJanela: 0, consentidosJanela: 0 };
      const dados: SinaisIndexacao = {
        perfisPublicados: s.perfisPublicados,
        calculosJanela: s.calculosJanela,
        consentidosJanela: s.consentidosJanela,
        conteudoLocalProprio: conteudoLocalProprio(c),
        populacao: c.populacao,
      };
      if (indexavel(dados, cfg)) indexaveis.add(c.slug);
    }
    if (!opts.coletor) ultimaDecisaoBoa = new Set(indexaveis); // guarda a última medição boa (caminho real)
  } catch (erro) {
    // Falha de medição: NÃO desindexar por falha. Usa a última decisão boa quando existe; sem ela
    // (partida fria), mantém index (nunca derruba página por falha transitória). O disjuntor e os
    // overrides acima já foram aplicados e permanecem respeitados.
    console.error("[seo] falha ao medir sinais de indexação; usando última decisão boa/mantendo index.", erro);
    const base = !opts.coletor ? ultimaDecisaoBoa : null;
    for (const c of precisaSinais) if (!base || base.has(c.slug)) indexaveis.add(c.slug);
  }
  return indexaveis;
}

// Cache curto do conjunto completo (uma medição por processo e por configuração, renovada por TTL).
function ttlMs(env: Env): number {
  const n = Number(env.INDEX_CACHE_TTL_MS ?? "60000");
  return Number.isFinite(n) && n >= 0 ? n : 60000;
}
let cache: { chave: string; em: number; promessa: Promise<Set<string>> } | null = null;

/** Conjunto de todas as cidades indexáveis (para o sitemap). Usa cache curto, salvo com injeção de teste. */
export function cidadesIndexaveis(opts: OpcoesIndexacao = {}): Promise<Set<string>> {
  const injetado = !!(opts.coletor || opts.forcado);
  if (injetado) return calcularIndexaveis(CIDADES.map((c) => c.slug), opts);
  const env = opts.env ?? process.env;
  const oficio = opts.oficio ?? getOficioAtivo().slug;
  const chave = JSON.stringify([oficio, env.SEO_NOINDEX_CIDADES ?? "", env.SEO_NOINDEX_CIDADES_LISTA ?? "", env.SEO_INDEX_CIDADES_SEMPRE ?? ""]);
  const agora = Date.now();
  if (cache && cache.chave === chave && agora - cache.em < ttlMs(env)) return cache.promessa;
  const promessa = calcularIndexaveis(CIDADES.map((c) => c.slug), opts);
  cache = { chave, em: agora, promessa };
  return promessa;
}

/** Uma cidade deve ser indexada? (para a página de cidade). */
export async function deveIndexarCidade(slug: string, opts: OpcoesIndexacao = {}): Promise<boolean> {
  const injetado = !!(opts.coletor || opts.forcado);
  if (injetado) return (await calcularIndexaveis([slug], opts)).has(slug);
  return (await cidadesIndexaveis(opts)).has(slug);
}

/** Limpa o cache curto (uso em teste). */
export function _limparCacheIndexacao(): void { cache = null; }
