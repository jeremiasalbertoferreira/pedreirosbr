import { CIDADES } from "../data/cidades";

/**
 * Noindex controlado das páginas /pedreiro-em/[cidade]. Desligado por padrão.
 *
 * SEO_NOINDEX_CIDADES: "off" (padrão; nada muda) | "sem-conteudo" | "lista".
 * SEO_NOINDEX_CIDADES_LISTA: slugs separados por vírgula. No modo "lista", só esses recebem
 *   noindex; no modo "sem-conteudo", são noindex forçado (somados às cidades sem conteúdo).
 * SEO_INDEX_CIDADES_SEMPRE: slugs que nunca recebem noindex, em qualquer modo.
 *
 * As variáveis são lidas a cada chamada (nunca no topo do módulo), para valerem em runtime.
 */

export type ModoNoindex = "off" | "sem-conteudo" | "lista";
export type ConfigNoindex = { modo: ModoNoindex; lista: Set<string>; sempre: Set<string> };
/** Recebe slugs de cidade e devolve os que TÊM conteúdo próprio. */
export type ConsultaConteudo = (slugs: string[]) => Promise<Set<string>>;
type Env = Record<string, string | undefined>;
type Opcoes = { env?: Env; consulta?: ConsultaConteudo };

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

/**
 * Uma cidade TEM conteúdo próprio se existir no banco qualquer um destes sinais:
 * Territory.paginaAtiva = true; TerritorySeat da cidade; Professional confirmado (verifiedAt);
 * Lead confirmado (verifiedAt). Registros não confirmados não contam.
 * O Prisma só é carregado aqui, sob demanda: em "off" e "lista" o banco nunca é tocado.
 */
export const consultaConteudoPrisma: ConsultaConteudo = async (slugs) => {
  const { prisma } = await import("../db");
  const [territorios, vagas, profissionais, pedidos] = await Promise.all([
    prisma.territory.findMany({ where: { slug: { in: slugs }, paginaAtiva: true }, select: { slug: true } }),
    prisma.territorySeat.findMany({ where: { territorySlug: { in: slugs } }, select: { territorySlug: true } }),
    prisma.professional.groupBy({ by: ["territorySlug"], where: { territorySlug: { in: slugs }, verifiedAt: { not: null } } }),
    prisma.lead.groupBy({ by: ["territorySlug"], where: { territorySlug: { in: slugs }, verifiedAt: { not: null } } }),
  ]);
  return new Set([
    ...territorios.map((t) => t.slug),
    ...vagas.map((v) => v.territorySlug),
    ...profissionais.map((p) => p.territorySlug),
    ...pedidos.map((l) => l.territorySlug),
  ]);
};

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
    const comConteudo = await (opts.consulta ?? consultaConteudoPrisma)(consultar);
    for (const s of consultar) if (!comConteudo.has(s)) noindex.add(s);
  } catch {
    // Fail-safe: erro ao consultar o banco mantém a cidade indexada. Nunca desindexar por falha.
    console.error("[seo] falha ao consultar conteúdo das cidades; mantendo index.");
  }
  return noindex;
}

export async function deveNoindexCidade(slug: string, opts: Opcoes = {}): Promise<boolean> {
  return (await cidadesComNoindex([slug], opts)).has(slug);
}
