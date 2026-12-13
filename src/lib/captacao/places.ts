/**
 * Captação sob demanda (fase 15) — cliente da Google Places API (New), parsing, normalização de
 * telefone, ranking e deduplicação. Tudo FAIL-SAFE: qualquer erro de rede/HTTP/JSON vira lista vazia
 * e um log sem a chave e sem telefone do cliente. NUNCA lança para o chamador. A chave nunca é logada.
 *
 * O `fetch` é injetável (padrão globalThis.fetch) para os testes simularem a rede sem jamais chamar o
 * Google de verdade.
 */
import { normalizarWhatsApp } from "../public-request";
import { googlePlacesApiKey, CAPTACAO_TIMEOUT_MS, CAPTACAO_MAX_CANDIDATOS } from "./config";

const PLACES_URL = "https://places.googleapis.com/v1/places:searchText";
// Só os campos necessários — custo mínimo (Text Search Pro/Enterprise conforme a FieldMask).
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
}

type FetchLike = (url: string, init: Record<string, unknown>) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/**
 * Normaliza um telefone brasileiro para o formato do wa.me (nacional canônico: DDD + número; celulares
 * ganham o 9). Devolve null para inválidos/sem número. `celular` = 11 dígitos (DDD + 9 + 8).
 */
export function normalizarTelefoneBR(raw: unknown): { telefone: string; celular: boolean } | null {
  const n = normalizarWhatsApp(raw);
  if (!n) return null;
  return { telefone: n, celular: n.length === 11 };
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

/** Uma chamada ao Places. Devolve os candidatos normalizados, ou [] em qualquer falha (fail-safe). */
async function chamarPlaces(textQuery: string, apiKey: string, fetchImpl: FetchLike): Promise<CandidatoBruto[]> {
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
      return [];
    }
    const data = await resp.json().catch(() => null);
    return parsePlaces(data);
  } catch {
    console.error("[captacao] Places indisponível (timeout/rede/JSON)");
    return [];
  }
}

/**
 * Busca candidatos no Places para (serviço, cidade, UF). Uma chamada; no máximo duas (a segunda, sem o
 * serviço no texto, só se a primeira vier vazia). Sem chave configurada → [] (recurso desligado). NUNCA
 * lança. O `fetchImpl` é injetável para teste; nenhum teste chama o Google de verdade.
 */
export async function buscarPlaces(
  input: { servico?: string; cidade: string; uf: string },
  fetchImpl: FetchLike = (globalThis.fetch as unknown as FetchLike),
): Promise<CandidatoBruto[]> {
  const apiKey = googlePlacesApiKey();
  if (!apiKey || typeof fetchImpl !== "function") return [];
  const primeira = await chamarPlaces(textoBusca(input.servico, input.cidade, input.uf), apiKey, fetchImpl);
  if (primeira.length > 0 || !input.servico) return primeira;
  // Primeira veio vazia: tenta uma vez sem o serviço no texto (ainda custo mínimo, máx. 2 chamadas).
  return chamarPlaces(textoBusca(undefined, input.cidade, input.uf), apiKey, fetchImpl);
}
