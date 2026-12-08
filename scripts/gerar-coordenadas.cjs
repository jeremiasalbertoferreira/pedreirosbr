/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Gera src/lib/data/coordenadas.ts com a latitude/longitude da SEDE de cada cidade de CIDADES
 * (src/lib/data/cidades.ts), cruzando por CÓDIGO IBGE com a base do IBGE municipios.csv.
 *
 * Reprodutível e sem rede: lê um CSV LOCAL (não versionado — é grande e externo ao repo) e um
 * arquivo versionado (cidades.ts). O resultado (coordenadas.ts) É versionado; o CI não precisa do CSV.
 *
 * Uso:
 *   node scripts/gerar-coordenadas.cjs [caminho-do-municipios.csv]
 * Padrão do CSV: /home/forja/esteira-pedreirosbr/dados/municipios.csv
 *
 * O CSV do IBGE tem o cabeçalho: codigo_ibge,nome,latitude,longitude,capital,codigo_uf,siafi_id,ddd,fuso_horario
 */
const fs = require("node:fs");
const path = require("node:path");

const CSV_PADRAO = "/home/forja/esteira-pedreirosbr/dados/municipios.csv";
const csvPath = process.argv[2] || CSV_PADRAO;
const raiz = path.resolve(__dirname, "..");
const cidadesPath = path.join(raiz, "src/lib/data/cidades.ts");
const saidaPath = path.join(raiz, "src/lib/data/coordenadas.ts");

// 1) Extrai (slug, ibge) de cidades.ts sem transpilar TS — regex por item da lista.
const cidadesSrc = fs.readFileSync(cidadesPath, "utf8");
const cidades = [];
const re = /\{\s*slug:\s*"([^"]+)",[^}]*?ibge:\s*"(\d+)"[^}]*?\}/g;
let m;
while ((m = re.exec(cidadesSrc)) !== null) cidades.push({ slug: m[1], ibge: m[2] });
if (!cidades.length) throw new Error("Nenhuma cidade extraída de cidades.ts — confira o formato.");

// 2) Lê o CSV e monta um mapa ibge -> {lat, lon}.
const csv = fs.readFileSync(csvPath, "utf8").split(/\r?\n/).filter(Boolean);
const header = csv[0].split(",");
const iIbge = header.indexOf("codigo_ibge");
const iLat = header.indexOf("latitude");
const iLon = header.indexOf("longitude");
if (iIbge < 0 || iLat < 0 || iLon < 0) throw new Error("CSV sem colunas codigo_ibge/latitude/longitude.");
const porIbge = new Map();
for (let k = 1; k < csv.length; k++) {
  const col = csv[k].split(",");
  const lat = Number(col[iLat]);
  const lon = Number(col[iLon]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  porIbge.set(col[iIbge], { lat, lon });
}

// 3) Cruza por IBGE, na ordem de CIDADES. Falha se faltar coordenada (dado incompleto não passa).
const linhas = [];
const faltando = [];
for (const c of cidades) {
  const co = porIbge.get(c.ibge);
  if (!co) { faltando.push(`${c.slug} (ibge ${c.ibge})`); continue; }
  linhas.push(`  "${c.slug}": { lat: ${co.lat}, lon: ${co.lon} },`);
}
if (faltando.length) {
  throw new Error(`Sem coordenada no CSV para ${faltando.length} cidade(s): ${faltando.slice(0, 10).join(", ")}${faltando.length > 10 ? "…" : ""}`);
}

const saida = `// GERADO por scripts/gerar-coordenadas.cjs — NÃO editar à mão.
// Latitude/longitude da SEDE de cada cidade de CIDADES (src/lib/data/cidades.ts), cruzado por código
// IBGE com a base municipios.csv do IBGE. Usado só pelo roteamento (haversine entre sedes, src/lib/roteamento.ts).
// Fonte local, sem rede. Regerar: node scripts/gerar-coordenadas.cjs [caminho-do-municipios.csv]

export interface Coordenada {
  lat: number;
  lon: number;
}

/** slug da cidade -> coordenada da sede. ${linhas.length} cidades (todas as de CIDADES). */
export const COORDENADAS: Record<string, Coordenada> = {
${linhas.join("\n")}
};
`;
fs.writeFileSync(saidaPath, saida);
console.log(`coordenadas.ts gerado: ${linhas.length} cidades.`);
