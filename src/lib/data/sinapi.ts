// GERADO por scripts/gerar-sinapi.cjs — NÃO editar à mão.
// Fonte: IBGE/SIDRA tabela 2296 ("Custo médio m² - moeda corrente"), por Unidade da Federação.
// SINAPI (Sistema Nacional de Pesquisa de Custos e Índices da Construção Civil), último mês disponível.
// Referência de CUSTO DE CONSTRUÇÃO (obra nova), não cotação nem orçamento de reforma.

export interface SinapiUF {
  /** Sigla da UF. */
  uf: string;
  /** Nome da UF. */
  nome: string;
  /** Custo médio do m² de construção na UF, em reais (R$/m²). */
  valor: number;
}

/** Mês de referência do dado (texto e código AAAAMM do SIDRA). */
export const SINAPI_MES_REFERENCIA = "outubro 2026";
export const SINAPI_MES_CODIGO = "202610";

/** Fonte pública do dado, para o link de atribuição honesta. */
export const SINAPI_FONTE = {
  nome: "IBGE/SIDRA — Custo médio do m² da construção (tabela 2296, SINAPI)",
  url: "https://sidra.ibge.gov.br/tabela/2296",
} as const;

/** Custo médio do m² por UF (R$/m²). 27 unidades da federação, ordenadas por sigla. */
export const SINAPI: SinapiUF[] = [
  { uf: "AC", nome: "Acre", valor: 2338.39 },
  { uf: "AL", nome: "Alagoas", valor: 1844.58 },
  { uf: "AM", nome: "Amazonas", valor: 2004.68 },
  { uf: "AP", nome: "Amapá", valor: 2032.98 },
  { uf: "BA", nome: "Bahia", valor: 1883.69 },
  { uf: "CE", nome: "Ceará", valor: 1890.17 },
  { uf: "DF", nome: "Distrito Federal", valor: 2062.82 },
  { uf: "ES", nome: "Espírito Santo", valor: 1813.22 },
  { uf: "GO", nome: "Goiás", valor: 2025.78 },
  { uf: "MA", nome: "Maranhão", valor: 1977.3 },
  { uf: "MG", nome: "Minas Gerais", valor: 1866.71 },
  { uf: "MS", nome: "Mato Grosso do Sul", valor: 1953.53 },
  { uf: "MT", nome: "Mato Grosso", valor: 2141.55 },
  { uf: "PA", nome: "Pará", valor: 2039.71 },
  { uf: "PB", nome: "Paraíba", valor: 1929.76 },
  { uf: "PE", nome: "Pernambuco", valor: 1799.75 },
  { uf: "PI", nome: "Piauí", valor: 1879.63 },
  { uf: "PR", nome: "Paraná", valor: 2166.36 },
  { uf: "RJ", nome: "Rio de Janeiro", valor: 2178.29 },
  { uf: "RN", nome: "Rio Grande do Norte", valor: 1893.33 },
  { uf: "RO", nome: "Rondônia", valor: 2196.18 },
  { uf: "RR", nome: "Roraima", valor: 2191.4 },
  { uf: "RS", nome: "Rio Grande do Sul", valor: 1981.13 },
  { uf: "SC", nome: "Santa Catarina", valor: 2255.42 },
  { uf: "SE", nome: "Sergipe", valor: 1778.93 },
  { uf: "SP", nome: "São Paulo", valor: 2096.45 },
  { uf: "TO", nome: "Tocantins", valor: 2088.94 },
];

/**
 * Média simples das 27 UFs (R$/m²), usada como referência de comparação nas páginas.
 * NÃO é o agregado nacional ponderado do IBGE: é a média aritmética entre os estados.
 */
export const SINAPI_MEDIA_UFS = 2011.51;

/**
 * Agregado NACIONAL oficial (Brasil) do SINAPI/IBGE, quando presente no extrato — senão null.
 * O extrato atual traz só as UFs, então a página usa SINAPI_MEDIA_UFS, rotulada como "média dos estados".
 */
export const SINAPI_NACIONAL: number | null = null;

export function getSinapi(uf?: string | null): SinapiUF | undefined {
  if (!uf) return undefined;
  const alvo = uf.toUpperCase();
  return SINAPI.find((s) => s.uf === alvo);
}
