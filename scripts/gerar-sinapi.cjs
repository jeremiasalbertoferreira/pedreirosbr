/* eslint-disable @typescript-eslint/no-require-imports -- script CJS executado direto pelo Node. */
// Gera src/lib/data/sinapi.ts a partir do extrato do IBGE SIDRA (tabela 2296,
// "Custo médio m² - moeda corrente", por Unidade da Federação, último mês disponível).
//
// Uso: node scripts/gerar-sinapi.cjs [caminho-do-json]
// Padrão: /home/forja/esteira-pedreirosbr/dados/sinapi-custo-m2-uf.json (leitura local).
//
// Reprodutível: roda de novo quando o IBGE publicar um mês novo. NÃO edite src/lib/data/sinapi.ts à mão.
// O JSON de origem é dado externo (não confiável): só lemos campos conhecidos, nunca executamos nada dele.
const fs = require("node:fs");
const path = require("node:path");

const ENTRADA = process.argv[2] || "/home/forja/esteira-pedreirosbr/dados/sinapi-custo-m2-uf.json";
const SAIDA = path.join(__dirname, "..", "src", "lib", "data", "sinapi.ts");

// Código da UF no IBGE (D1C) → sigla + nome. As 27 unidades da federação.
const UF_POR_CODIGO = {
  "11": ["RO", "Rondônia"], "12": ["AC", "Acre"], "13": ["AM", "Amazonas"], "14": ["RR", "Roraima"],
  "15": ["PA", "Pará"], "16": ["AP", "Amapá"], "17": ["TO", "Tocantins"], "21": ["MA", "Maranhão"],
  "22": ["PI", "Piauí"], "23": ["CE", "Ceará"], "24": ["RN", "Rio Grande do Norte"], "25": ["PB", "Paraíba"],
  "26": ["PE", "Pernambuco"], "27": ["AL", "Alagoas"], "28": ["SE", "Sergipe"], "29": ["BA", "Bahia"],
  "31": ["MG", "Minas Gerais"], "32": ["ES", "Espírito Santo"], "33": ["RJ", "Rio de Janeiro"],
  "35": ["SP", "São Paulo"], "41": ["PR", "Paraná"], "42": ["SC", "Santa Catarina"], "43": ["RS", "Rio Grande do Sul"],
  "50": ["MS", "Mato Grosso do Sul"], "51": ["MT", "Mato Grosso"], "52": ["GO", "Goiás"], "53": ["DF", "Distrito Federal"],
};

function main() {
  const bruto = JSON.parse(fs.readFileSync(ENTRADA, "utf8"));
  if (!Array.isArray(bruto)) throw new Error("JSON do SIDRA inesperado: raiz não é lista");

  const linhas = bruto.filter(
    (r) => r && r.NC === "3" && typeof r.D1C === "string" && typeof r.V === "string" && /custo m/i.test(String(r.D2N || "")),
  );
  // Agregado NACIONAL oficial (nível territorial Brasil, NC="1"), quando o extrato o trouxer. Hoje o
  // extrato só tem UFs; então fica null e a página usa a média das UFs, rotulada como tal.
  const linhaBrasil = bruto.find(
    (r) => r && (r.NC === "1" || /^brasil$/i.test(String(r.D1N || r.NN || ""))) && typeof r.V === "string" && /custo m/i.test(String(r.D2N || "")),
  );
  const nacional = linhaBrasil && Number.isFinite(Number(linhaBrasil.V)) ? Math.round(Number(linhaBrasil.V) * 100) / 100 : null;
  const meses = [...new Set(linhas.map((r) => `${r.D3C}|${r.D3N}`))];
  if (meses.length !== 1) throw new Error(`Esperado 1 mês de referência, veio: ${meses.join(", ")}`);
  const [mesCodigo, mesNome] = meses[0].split("|");

  const ufs = [];
  for (const r of linhas) {
    const par = UF_POR_CODIGO[r.D1C];
    if (!par) throw new Error(`Código de UF desconhecido no IBGE: ${r.D1C}`);
    const valor = Number(r.V);
    if (!Number.isFinite(valor) || valor <= 0) throw new Error(`Valor inválido para ${par[0]}: ${r.V}`);
    ufs.push({ uf: par[0], nome: par[1], valor: Math.round(valor * 100) / 100 });
  }
  ufs.sort((a, b) => a.uf.localeCompare(b.uf));
  if (ufs.length !== 27) throw new Error(`Esperado 27 UFs, vieram ${ufs.length}`);

  // Média de referência entre as UFs (média simples; NÃO é o agregado nacional ponderado do IBGE).
  const media = Math.round((ufs.reduce((s, u) => s + u.valor, 0) / ufs.length) * 100) / 100;

  const linhasTs = ufs.map((u) => `  { uf: ${JSON.stringify(u.uf)}, nome: ${JSON.stringify(u.nome)}, valor: ${u.valor} },`).join("\n");
  const conteudo = `// GERADO por scripts/gerar-sinapi.cjs — NÃO editar à mão.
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
export const SINAPI_MES_REFERENCIA = ${JSON.stringify(mesNome)};
export const SINAPI_MES_CODIGO = ${JSON.stringify(mesCodigo)};

/** Fonte pública do dado, para o link de atribuição honesta. */
export const SINAPI_FONTE = {
  nome: "IBGE/SIDRA — Custo médio do m² da construção (tabela 2296, SINAPI)",
  url: "https://sidra.ibge.gov.br/tabela/2296",
} as const;

/** Custo médio do m² por UF (R$/m²). 27 unidades da federação, ordenadas por sigla. */
export const SINAPI: SinapiUF[] = [
${linhasTs}
];

/**
 * Média simples das 27 UFs (R$/m²), usada como referência de comparação nas páginas.
 * NÃO é o agregado nacional ponderado do IBGE: é a média aritmética entre os estados.
 */
export const SINAPI_MEDIA_UFS = ${media};

/**
 * Agregado NACIONAL oficial (Brasil) do SINAPI/IBGE, quando presente no extrato — senão null.
 * O extrato atual traz só as UFs, então a página usa SINAPI_MEDIA_UFS, rotulada como "média dos estados".
 */
export const SINAPI_NACIONAL: number | null = ${nacional === null ? "null" : nacional};

export function getSinapi(uf?: string | null): SinapiUF | undefined {
  if (!uf) return undefined;
  const alvo = uf.toUpperCase();
  return SINAPI.find((s) => s.uf === alvo);
}
`;
  fs.writeFileSync(SAIDA, conteudo);
  console.log(`sinapi.ts gerado: ${ufs.length} UFs, mês ${mesNome} (${mesCodigo}), média R$ ${media}/m².`);
}

main();
