import type { MetadataRoute } from "next";
import { getOficioAtivo, SITE_URL } from "../oficios";
import { CIDADES } from "../lib/data/cidades";
import { UFS } from "../lib/data/ufs";
import { QUANTIDADES } from "../lib/quantidades";
import { KITS_LISTA } from "../lib/materiais-kit/conteudo";
import { cidadesIndexaveis } from "../lib/seo/indexacao";

// Fase 13: o sitemap lista só as células indexáveis, decididas em runtime (indexavel + disjuntor
// seo:noindex_forcado). Por isso é dinâmico — reflete as mudanças de sinais e do disjuntor sem redeploy,
// com o mesmo cache curto (INDEX_CACHE_TTL_MS) da página de cidade. Sem ISR/lastModified artificial.
export const dynamic = "force-dynamic";

/** URLs públicas canônicas. Sem lastModified artificial a cada build. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const oficio = getOficioAtivo();

  const estaticas: MetadataRoute.Sitemap = [
    { url: SITE_URL, priority: 1 },
    { url: `${SITE_URL}/calculadoras`, priority: 0.9 },
    { url: `${SITE_URL}/orcamento`, priority: 0.9 },
    { url: `${SITE_URL}/quanto-cobrar`, priority: 0.8 },
    { url: `${SITE_URL}/materiais`, priority: 0.7 },
    { url: `${SITE_URL}/anuncie`, priority: 0.4 },
    { url: `${SITE_URL}/para-pedreiros`, priority: 0.8 },
    { url: `${SITE_URL}/metodologia`, lastModified: "2026-12-05", priority: 0.7 },
    { url: `${SITE_URL}/contato`, priority: 0.5 },
    { url: `${SITE_URL}/termos`, priority: 0.3 },
    { url: `${SITE_URL}/politica-de-privacidade`, priority: 0.3 },
    { url: `${SITE_URL}/politica-de-cookies`, priority: 0.3 },
    { url: `${SITE_URL}/exclusao-de-dados`, priority: 0.3 },
  ];

  const calculadoras: MetadataRoute.Sitemap = [...oficio.servicos, ...QUANTIDADES].map((s) => ({
    url: `${SITE_URL}/calculadoras/${s.slug}`,
    changeFrequency: "weekly",
    priority: 0.8,
  }));

  // Páginas de custo de construção por UF (fase 13): 27, sempre indexáveis (conteúdo próprio SINAPI/IBGE).
  const custoDaObra: MetadataRoute.Sitemap = UFS.map((u) => ({
    url: `${SITE_URL}/custo-da-obra/${u.uf.toLowerCase()}`,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  // Kits de materiais por serviço (fase 18): indexáveis, conteúdo próprio (consumo das calculadoras).
  const materiais: MetadataRoute.Sitemap = KITS_LISTA.map((k) => ({
    url: `${SITE_URL}/materiais/${k.servico}`,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  // Cidades: SÓ as células indexáveis (fase 13) — a mesma função que decide o noindex da página.
  const indexaveis = await cidadesIndexaveis();
  const cidades: MetadataRoute.Sitemap = CIDADES.filter((c) => indexaveis.has(c.slug)).map((c) => ({
    url: `${SITE_URL}/pedreiro-em/${c.slug}`,
    changeFrequency: "weekly",
    priority: 0.7,
  }));

  return [...estaticas, ...calculadoras, ...materiais, ...custoDaObra, ...cidades];
}
