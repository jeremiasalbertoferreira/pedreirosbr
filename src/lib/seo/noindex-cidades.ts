import { CIDADES } from "../data/cidades";

/**
 * Noindex controlado das páginas /pedreiro-em/[cidade]. Desligado por padrão.
 *
 * SEO_NOINDEX_CIDADES: "off" (padrão; nada muda) | "sem-conteudo" | "lista".
 * SEO_NOINDEX_CIDADES_LISTA: slugs separados por vírgula. No modo "lista", só esses recebem
 *   noindex; no modo "sem-conteudo", são noindex forçado (somados às cidades sem conteúdo).
 * SEO_INDEX_CIDADES_SEMPRE: slugs que nunca recebem noindex, em qualquer modo.
 *
 * As páginas de cidade e o sitemap são estáticos: tudo isto roda no BUILD (`next build`).
 * As variáveis (e, no modo "sem-conteudo", o DATABASE_URL) precisam existir no build; sem elas,
 * o resultado é "off"/index. Mudar uma variável só vale no próximo deploy.
 */

export type ModoNoindex = "off" | "sem-conteudo" | "lista";
export type ConfigNoindex = { modo: ModoNoindex; lista: Set<string>; sempre: Set<string> };
/** Recebe slugs de cidade e devolve os que TÊM conteúdo próprio. */
export type ConsultaConteudo = (slugs: string[]) => Promise<Set<string>>;
type Env = Record<string, string | undefined>;
type Opcoes = { env?: Env; consulta?: ConsultaConteudo; timeoutMs?: number };

const MODOS: ModoNoindex[] = ["off", "sem-conteudo", "lista"];
let avisouModoInvalido = false;

function lerSlugs(valor: string | undefined): Set<string> {
  const validos = new Set(CIDADES.map((c) => c.slug));
  return new Set(
    (valor ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && validos.has(s)),
  );
}

export function lerConfigNoindex(env: Env = process.env): ConfigNoindex {
  const bruto = (env.SEO_NOINDEX_CIDADES ?? "").trim().toLowerCase();
  let modo: ModoNoindex = "off";
  if ((MODOS as string[]).includes(bruto)) modo = bruto as ModoNoindex;
  else if (bruto && !avisouModoInvalido) {
    avisouModoInvalido = true;
    console.warn("[seo] SEO_NOINDEX_CIDADES com valor desconhecido; usando off.");
  }
  return { modo, lista: lerSlugs(env.SEO_NOINDEX_CIDADES_LISTA), sempre: lerSlugs(env.SEO_INDEX_CIDADES_SEMPRE) };
}

/** Slug de território → slug da cidade ("osasco-sp/jardim-rosa" → "osasco-sp"). */
export function cidadeDoTerritorio(slug: string): string {
  return slug.split("/")[0];
}

/**
 * Uma cidade TEM conteúdo próprio se existir no banco qualquer um destes sinais:
 * Territory.paginaAtiva = true (da cidade ou de um bairro dela); TerritorySeat da cidade
 * (enquanto a vaga existir, paga ou aguardando pagamento); Professional confirmado (verifiedAt);
 * Lead confirmado (verifiedAt). Profissional e pedido sem verifiedAt não contam.
 * Os slugs gravados são normalizados para o slug da cidade, para um registro de bairro contar
 * para a cidade. O Prisma só é carregado aqui, sob demanda: em "off" e "lista" o banco nunca é tocado.
 */
export const consultaConteudoPrisma: ConsultaConteudo = async (slugs) => {
  const { prisma } = await import("../db");
  const verificado = { verifiedAt: { not: null } };
  const [territorios, vagas, profissionais, pedidos] = await Promise.all([
    prisma.territory.findMany({ where: { paginaAtiva: true }, select: { slug: true } }),
    prisma.territorySeat.findMany({ select: { territorySlug: true } }),
    prisma.professional.groupBy({ by: ["territorySlug"], where: verificado }),
    prisma.lead.groupBy({ by: ["territorySlug"], where: verificado }),
  ]);
  const pedidas = new Set(slugs);
  const comConteudo = new Set<string>();
  for (const bruto of [
    ...territorios.map((t) => t.slug),
    ...vagas.map((v) => v.territorySlug),
    ...profissionais.map((p) => p.territorySlug),
    ...pedidos.map((l) => l.territorySlug),
  ]) {
    const cidade = cidadeDoTerritorio(bruto);
    if (pedidas.has(cidade)) comConteudo.add(cidade);
  }
  return comConteudo;
};

/** Consulta mais lenta que isso cai no fail-safe (index). */
export const TIMEOUT_CONSULTA_MS = 10_000;
/**
 * Banco vazio ou errado (staging, restore) não lança erro, mas faria todas as cidades virarem
 * noindex. Se nenhuma de pelo menos este número de cidades tiver conteúdo, trata como anomalia.
 */
export const MIN_CIDADES_PARA_ANOMALIA = 50;

function comTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rejeita) => {
    timer = setTimeout(() => rejeita(new Error(`consulta passou de ${ms} ms`)), ms);
  });
  return Promise.race([p, limite]).finally(() => clearTimeout(timer));
}

/** Devolve o conjunto de slugs (entre os informados) que devem receber noindex. */
export async function cidadesComNoindex(slugs: string[], opts: Opcoes = {}): Promise<Set<string>> {
  const { modo, lista, sempre } = lerConfigNoindex(opts.env ?? process.env);
  const noindex = new Set<string>();
  if (modo === "off") return noindex;

  const candidatos = slugs.filter((s) => !sempre.has(s));
  for (const s of candidatos) if (lista.has(s)) noindex.add(s);
  if (modo === "lista") return noindex;

  const consultar = candidatos.filter((s) => !lista.has(s));
  if (consultar.length === 0) return noindex;
  try {
    const consulta = opts.consulta ?? consultaConteudoPrisma;
    const comConteudo = await comTimeout(
      Promise.resolve().then(() => consulta(consultar)),
      opts.timeoutMs ?? TIMEOUT_CONSULTA_MS,
    );
    if (comConteudo.size === 0 && consultar.length >= MIN_CIDADES_PARA_ANOMALIA) {
      // Fail-safe: nenhuma cidade com conteúdo é sinal de banco vazio ou errado, não de realidade.
      console.error(`[seo] nenhuma de ${consultar.length} cidades tem conteúdo no banco; anomalia, mantendo index.`);
      return noindex;
    }
    for (const s of consultar) if (!comConteudo.has(s)) noindex.add(s);
  } catch (erro) {
    // Fail-safe: erro ao consultar o banco mantém a cidade indexada. Nunca desindexar por falha.
    console.error("[seo] falha ao consultar conteúdo das cidades; mantendo index.", erro);
  }
  return noindex;
}

/**
 * Resultado das 851 cidades, calculado uma vez por processo e por configuração. No build, cada
 * worker faz uma única consulta em lote (não 4 consultas por página), e página e sitemap usam
 * a mesma foto do banco.
 */
const cacheTodas = new Map<string, Promise<Set<string>>>();
export function noindexTodasAsCidades(env: Env = process.env): Promise<Set<string>> {
  const { modo, lista, sempre } = lerConfigNoindex(env);
  if (modo === "off") return Promise.resolve(new Set());
  const chave = JSON.stringify([modo, [...lista].sort(), [...sempre].sort()]);
  let r = cacheTodas.get(chave);
  if (!r) {
    r = cidadesComNoindex(CIDADES.map((c) => c.slug), { env });
    cacheTodas.set(chave, r);
  }
  return r;
}

export async function deveNoindexCidade(slug: string, opts: Opcoes = {}): Promise<boolean> {
  if (!opts.consulta) return (await noindexTodasAsCidades(opts.env ?? process.env)).has(slug);
  return (await cidadesComNoindex([slug], opts)).has(slug);
}
