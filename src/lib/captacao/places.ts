/**
 * Captação sob demanda (fase 15) — cliente da Google Places API (New), parsing, normalização de
 * telefone, ranking e deduplicação. Tudo FAIL-SAFE: qualquer erro de rede/HTTP/JSON vira lista vazia
 * e um log sem a chave e sem telefone do cliente. NUNCA lança para o chamador. A chave nunca é logada.
 *
 * O `fetch` é injetável (padrão globalThis.fetch) para os testes simularem a rede sem jamais chamar o
 * Google de verdade.
 */
import { normalizarWhatsApp } from "../public-request";
import { distanciaKm, raioRoteamentoKm } from "../roteamento";
import { googlePlacesApiKey, CAPTACAO_TIMEOUT_MS, CAPTACAO_MAX_CANDIDATOS } from "./config";

const PLACES_URL = "https://places.googleapis.com/v1/places:searchText";
// Só os campos necessários — custo mínimo (Text Search Pro/Enterprise conforme a FieldMask).
// Fase 17: `places.location` entra para o filtro de localidade por distância (≤ 40 km).
const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.nationalPhoneNumber",
  "places.internationalPhoneNumber",
  "places.rating",
  "places.userRatingCount",
  "places.formattedAddress",
  "places.googleMapsUri",
  "places.businessStatus",
  "places.location",
].join(",");

export interface CandidatoBruto {
  placeId: string;
  nome: string;
  telefone: string; // normalizado nacional (DDD + número); wa.me usa 55 + telefone
  celular: boolean; // celular (11 dígitos) é preferido no ranking
  nota: number | null;
  avaliacoes: number;
  endereco: string | null;
  mapsUri: string | null;
  // Fase 17: coordenadas do candidato (places.location), quando o Places informa. Usadas só no filtro de
  // localidade por distância; persistem no cache. Ausentes nas linhas anteriores à fase 17.
  lat?: number | null;
  lon?: number | null;
}

/** Coordenada da sede da cidade do pedido (para o filtro por distância). */
export interface CoordCidade { lat: number; lon: number }

type FetchLike = (url: string, init: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/** DDDs brasileiros válidos (Anatel). Qualquer outro prefixo de 2 dígitos é descartado. */
const DDDS_VALIDOS = new Set([
  "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "21", "22", "24", "27", "28",
  "31", "32", "33", "34", "35", "37", "38",
  "41", "42", "43", "44", "45", "46", "47", "48", "49",
  "51", "53", "54", "55",
  "61", "62", "63", "64", "65", "66", "67", "68", "69",
  "71", "73", "74", "75", "77", "79",
  "81", "82", "83", "84", "85", "86", "87", "88", "89",
  "91", "92", "93", "94", "95", "96", "97", "98", "99",
]);

/**
 * Normaliza um telefone brasileiro para o formato do wa.me (nacional canônico: DDD + número; celulares
 * ganham o 9). Valida o DDD e exige que o celular (11 dígitos) comece o assinante em 9. Devolve null para
 * inválidos/sem número/DDD inexistente. `celular` = 11 dígitos (DDD + 9 + 8); fixo = 10 dígitos.
 */
export function normalizarTelefoneBR(raw: unknown): { telefone: string; celular: boolean } | null {
  const n = normalizarWhatsApp(raw);
  if (!n) return null;
  if (!DDDS_VALIDOS.has(n.slice(0, 2))) return null;
  if (n.length === 11) {
    if (n[2] !== "9") return null; // celular brasileiro: o assinante começa em 9
    return { telefone: n, celular: true };
  }
  return { telefone: n, celular: false }; // 10 dígitos → fixo
}

/** Texto da busca do Places: "pedreiro empreiteiro <serviço> em <Cidade> <UF>". */
export function textoBusca(servico: string | undefined, cidade: string, uf: string): string {
  const s = (servico ?? "").trim();
  return `pedreiro empreiteiro${s ? ` ${s}` : ""} em ${cidade} ${uf}`.replace(/\s+/g, " ").trim();
}

/**
 * Lê a resposta do Places (New) numa lista de candidatos NORMALIZADOS. Descarta: fechado
 * (businessStatus diferente de OPERATIONAL quando informado), sem telefone válido, e duplicados por
 * place_id ou por telefone (mantém o primeiro). Preço do serviço/dados do cliente nunca entram aqui.
 */
export function parsePlaces(resposta: unknown): CandidatoBruto[] {
  const places = (resposta && typeof resposta === "object" ? (resposta as { places?: unknown }).places : null);
  if (!Array.isArray(places)) return [];
  const out: CandidatoBruto[] = [];
  const vistosPlace = new Set<string>();
  const vistosTel = new Set<string>();
  for (const p of places) {
    if (!p || typeof p !== "object") continue;
    const o = p as Record<string, unknown>;
    const placeId = typeof o.id === "string" ? o.id : "";
    if (!placeId) continue;
    const status = typeof o.businessStatus === "string" ? o.businessStatus : "";
    if (status && status !== "OPERATIONAL") continue; // fechado/temporariamente fechado → fora
    const tel = normalizarTelefoneBR(o.nationalPhoneNumber) ?? normalizarTelefoneBR(o.internationalPhoneNumber);
    if (!tel) continue; // sem telefone válido → fora
    if (vistosPlace.has(placeId) || vistosTel.has(tel.telefone)) continue; // dedup por place_id e telefone
    const displayName = o.displayName && typeof o.displayName === "object"
      ? (o.displayName as { text?: unknown }).text : o.displayName;
    const nome = (typeof displayName === "string" && displayName.trim()) ? displayName.trim().slice(0, 200) : "Profissional";
    const notaRaw = typeof o.rating === "number" && Number.isFinite(o.rating) ? o.rating : null;
    const avaliacoes = typeof o.userRatingCount === "number" && o.userRatingCount >= 0 ? Math.floor(o.userRatingCount) : 0;
    const loc = o.location && typeof o.location === "object" ? o.location as Record<string, unknown> : null;
    const lat = loc && typeof loc.latitude === "number" && Number.isFinite(loc.latitude) ? loc.latitude : null;
    const lon = loc && typeof loc.longitude === "number" && Number.isFinite(loc.longitude) ? loc.longitude : null;
    vistosPlace.add(placeId);
    vistosTel.add(tel.telefone);
    out.push({
      placeId,
      nome,
      telefone: tel.telefone,
      celular: tel.celular,
      nota: notaRaw,
      avaliacoes,
      endereco: typeof o.formattedAddress === "string" ? o.formattedAddress.slice(0, 300) : null,
      mapsUri: typeof o.googleMapsUri === "string" ? o.googleMapsUri.slice(0, 300) : null,
      lat,
      lon,
    });
  }
  return out;
}

/** Score de ranking: nota pesa mais, depois log do volume de avaliações, e celular na frente de fixo. */
export function scoreCandidato(c: CandidatoBruto): number {
  const nota = c.nota ?? 0;
  const volume = Math.log10(1 + c.avaliacoes);
  return nota * 10 + volume + (c.celular ? 0.5 : 0) + (nota >= 4.3 ? 0.3 : 0);
}

/**
 * Ordena por score e corta em CAPTACAO_MAX_CANDIDATOS, excluindo telefones de profissionais já
 * cadastrados e candidatos marcados "recusou" (por place_id ou telefone). A lista de entrada já vem
 * deduplicada por parsePlaces; aqui fazemos a dedup final por telefone de novo (defensivo, caso a lista
 * venha do cache concatenada). Determinístico: empate de score decide pelo placeId.
 */
export function rankear(
  candidatos: CandidatoBruto[],
  exclusoes: { telefonesForaRanking?: Iterable<string>; placeIdsForaRanking?: Iterable<string> } = {},
): CandidatoBruto[] {
  const foraTel = new Set(exclusoes.telefonesForaRanking ?? []);
  const foraPlace = new Set(exclusoes.placeIdsForaRanking ?? []);
  const vistosTel = new Set<string>();
  const vistosPlace = new Set<string>();
  const elegiveis = candidatos.filter((c) => {
    if (foraTel.has(c.telefone) || foraPlace.has(c.placeId)) return false;
    if (vistosTel.has(c.telefone) || vistosPlace.has(c.placeId)) return false;
    vistosTel.add(c.telefone);
    vistosPlace.add(c.placeId);
    return true;
  });
  elegiveis.sort((a, b) => {
    const d = scoreCandidato(b) - scoreCandidato(a);
    return d !== 0 ? d : a.placeId.localeCompare(b.placeId);
  });
  return elegiveis.slice(0, CAPTACAO_MAX_CANDIDATOS);
}

const semAcento = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const escaparRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Filtro de localidade (fase 17, mais estrito): mantém o candidato só se
 *  (a) o endereço contém o NOME DA CIDADE do pedido por PALAVRA INTEIRA, sem acento (ex.: "ibirite" não
 *      casa "ibiritepe"); OU
 *  (b) há coordenadas do candidato E da cidade do pedido, e a distância é ≤ raioKm (padrão 40 km, o mesmo
 *      do roteamento — reutiliza distanciaKm/raioRoteamentoKm).
 * A aceitação só pelo token da UF foi REMOVIDA. Candidato sem casar a cidade por endereço e SEM coordenadas
 * utilizáveis (inclusive sem endereço E sem coordenadas) FICA DE FORA. `coordCidade` nulo = sem base de
 * distância: vale só a regra (a).
 */
export function filtrarPorLocalidade(
  candidatos: CandidatoBruto[], cidade: string, uf: string,
  coordCidade: CoordCidade | null = null, raioKm: number = raioRoteamentoKm(),
): CandidatoBruto[] {
  void uf; // a UF não basta mais por si só (mantido na assinatura por compatibilidade)
  const cidadeRe = new RegExp(`(^|[^a-z0-9])${escaparRegex(semAcento(cidade))}([^a-z0-9]|$)`);
  return candidatos.filter((c) => {
    if (c.endereco && cidadeRe.test(semAcento(c.endereco))) return true; // (a) cidade por palavra inteira
    if (coordCidade && typeof c.lat === "number" && typeof c.lon === "number") {
      return distanciaKm(coordCidade.lat, coordCidade.lon, c.lat, c.lon) <= raioKm; // (b) ≤ 40 km
    }
    return false; // sem cidade no endereço e sem coordenadas → fora
  });
}

/** Resultado de uma busca: `ok` distingue resposta válida (mesmo vazia) de FALHA (não cacheável). */
export interface ResultadoBusca { ok: boolean; candidatos: CandidatoBruto[] }

/** Uma chamada ao Places. ok=false em qualquer falha (HTTP/timeout/rede/JSON inválido) — nunca cacheável. */
async function chamarPlaces(textQuery: string, apiKey: string, fetchImpl: FetchLike): Promise<ResultadoBusca> {
  try {
    const resp = await fetchImpl(PLACES_URL, {
      method: "POST",
      signal: AbortSignal.timeout(CAPTACAO_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify({ textQuery, languageCode: "pt-BR", regionCode: "BR" }),
    });
    if (!resp.ok) {
      // 429/cota/5xx/4xx: só o status entra no log, nunca a chave nem dados do cliente.
      console.error("[captacao] Places respondeu", resp.status);
      return { ok: false, candidatos: [] };
    }
    let data: unknown;
    try { data = await resp.json(); } catch { console.error("[captacao] Places devolveu JSON inválido"); return { ok: false, candidatos: [] }; }
    return { ok: true, candidatos: parsePlaces(data) };
  } catch {
    console.error("[captacao] Places indisponível (timeout/rede)");
    return { ok: false, candidatos: [] };
  }
}

/**
 * Busca candidatos no Places para (serviço, cidade, UF), já filtrados pela localidade. Uma chamada; no
 * máximo duas (a segunda, sem o serviço no texto, só quando a primeira respondeu VÁLIDA e vazia — nunca
 * para repetir uma falha). `ok=false` sinaliza falha (o chamador não deve cachear). Sem chave → ok:false.
 * NUNCA lança. O `fetchImpl` é injetável para teste; nenhum teste chama o Google de verdade.
 */
export async function buscarPlaces(
  input: { servico?: string; cidade: string; uf: string; coordCidade?: CoordCidade | null },
  fetchImpl: FetchLike = (globalThis.fetch as unknown as FetchLike),
): Promise<ResultadoBusca> {
  const apiKey = googlePlacesApiKey();
  if (!apiKey || typeof fetchImpl !== "function") return { ok: false, candidatos: [] };
  const filtrar = (r: ResultadoBusca): ResultadoBusca => ({ ok: r.ok, candidatos: filtrarPorLocalidade(r.candidatos, input.cidade, input.uf, input.coordCidade ?? null) });
  const primeira = await chamarPlaces(textoBusca(input.servico, input.cidade, input.uf), apiKey, fetchImpl);
  if (!primeira.ok) return primeira; // falha: não tenta de novo nem cacheia
  if (primeira.candidatos.length > 0 || !input.servico) return filtrar(primeira);
  // Primeira respondeu válida e vazia: tenta uma vez sem o serviço no texto (máx. 2 chamadas).
  const segunda = await chamarPlaces(textoBusca(undefined, input.cidade, input.uf), apiKey, fetchImpl);
  // Segunda falhou, mas a primeira foi válida e vazia → resultado válido vazio (cacheável).
  return segunda.ok ? filtrar(segunda) : { ok: true, candidatos: [] };
}
