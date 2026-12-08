/**
 * Roteamento rápido e matching por regra (fase 9). Puro e determinístico: só geografia (haversine entre
 * sedes), disponibilidade declarada no perfil e ofício. Sem rede, sem efeito colateral. As coordenadas
 * vêm de src/lib/data/coordenadas.ts (gerado de IBGE por scripts/gerar-coordenadas.cjs).
 *
 * Quem decide a ENTREGA é o modelo-novo; aqui mora só a REGRA de quem é candidato e em que ordem:
 *  - cidade: mesma cidade sempre; senão, cidades-sede a até ROTEAMENTO_RAIO_KM (padrão 40, teto 80);
 *  - disponibilidade: só BARRA quando o perfil diz explicitamente "disponível a partir de" uma data futura
 *    (e a informação ainda está fresca); caso contrário, não barra (fail-open — não esvazia a cidade);
 *  - ofício: só quando o pedido tem ofício; profissional generalista/"pedreiro" casa com tudo.
 */
import { COORDENADAS } from "./data/coordenadas";
import { disponibilidadeVisivel } from "./perfil-publico/disponibilidade";

type Env = Record<string, string | undefined>;

/** Raio de busca por cidades vizinhas, em km. Padrão 40, teto 80. Fail-closed (valor inválido → 40). */
export function raioRoteamentoKm(env: Env = process.env): number {
  const v = env.ROTEAMENTO_RAIO_KM;
  if (v === undefined || v.trim() === "") return 40;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 80 ? n : 40;
}

/**
 * Prazo (horas) para o profissional aceitar uma oferta paga (QUERO ESTE) antes de a oferta expirar e o
 * pedido passar ao próximo candidato. Padrão 2, teto 24. Fail-closed. NÃO encurta o prazo de pagamento de
 * uma cobrança já emitida (AGUARDANDO_PAGAMENTO), que segue com as suas 24 h próprias.
 */
export function prazoAceiteOfertaHoras(env: Env = process.env): number {
  const v = env.OFERTA_PRAZO_ACEITE_HORAS;
  if (v === undefined || v.trim() === "") return 2;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 24 ? n : 2;
}

/** Máximo de profissionais que um pedido percorre. Depois disso fica aguardando até expirar nos 7 dias. */
export const MAX_PROFISSIONAIS_POR_PEDIDO = 5;

const R_TERRA_KM = 6371;
const rad = (graus: number) => (graus * Math.PI) / 180;

/** Distância em km entre dois pontos (haversine). */
export function distanciaKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R_TERRA_KM * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Distância entre as sedes de duas cidades (slug). 0 se iguais; null se faltar coordenada de alguma. */
export function distanciaEntreCidades(a: string, b: string): number | null {
  if (a === b) return 0;
  const ca = COORDENADAS[a];
  const cb = COORDENADAS[b];
  if (!ca || !cb) return null;
  return distanciaKm(ca.lat, ca.lon, cb.lat, cb.lon);
}

export interface CidadeVizinha {
  slug: string;
  distanciaKm: number;
}

/**
 * Cidades (slug) com sede a até `raioKm` da cidade dada, exceto ela própria, ordenadas por distância
 * crescente (empate por slug, estável). Cidade sem coordenada conhecida devolve lista vazia.
 */
export function cidadesDentroDoRaio(slug: string, raioKm: number): CidadeVizinha[] {
  const base = COORDENADAS[slug];
  if (!base) return [];
  const out: CidadeVizinha[] = [];
  for (const [s, c] of Object.entries(COORDENADAS)) {
    if (s === slug) continue;
    const d = distanciaKm(base.lat, base.lon, c.lat, c.lon);
    if (d <= raioKm) out.push({ slug: s, distanciaKm: d });
  }
  out.sort((x, y) => x.distanciaKm - y.distanciaKm || (x.slug < y.slug ? -1 : x.slug > y.slug ? 1 : 0));
  return out;
}

/**
 * A cidade-sede do profissional atende um pedido desta cidade? Mesma cidade sempre; senão, dentro do raio
 * (haversine entre sedes). Determinístico: a mesma resposta na oferta, no aceite e na entrega.
 */
export function cidadeAtendePedido(profSlug: string, leadSlug: string, raioKm: number = raioRoteamentoKm()): boolean {
  if (profSlug === leadSlug) return true;
  const d = distanciaEntreCidades(leadSlug, profSlug);
  return d !== null && d <= raioKm;
}

/**
 * Disponível para roteamento segundo o perfil. Só BARRA quando o perfil diz explicitamente "disponível a
 * partir de" uma data FUTURA e essa informação ainda está fresca (<= 30 dias, igual à visibilidade na
 * página). Sem data, data no passado ou informação velha → disponível (não barra). Os dias de atendimento
 * (diasAtendimento) NÃO barram: o pedido vale por 7 dias e o profissional combina o dia com o cliente.
 * Fail-OPEN de propósito: a maioria dos perfis não preenche disponibilidade e não pode ficar de fora.
 */
export function disponivelParaRoteamento(
  prof: { disponivelAPartirDe: Date | null; disponibilidadeAtualizadaEm: Date | null },
  agora: Date = new Date(),
): boolean {
  const d = prof.disponivelAPartirDe;
  if (!d) return true;
  if (!disponibilidadeVisivel(prof.disponibilidadeAtualizadaEm, agora)) return true; // informação velha: ignora
  return d.getTime() <= agora.getTime();
}

/**
 * O ofício do pedido é compatível com o profissional? Pedido SEM ofício → compatível (sem filtro).
 * Profissional sem especialidade marcada (generalista) → compatível com tudo. "pedreiro" (geral), de
 * qualquer lado, casa. Caso contrário, o ofício do pedido precisa estar entre as especialidades do perfil.
 */
export function oficioCompativel(perfilOficios: readonly string[] | null | undefined, oficioPedido: string | null | undefined): boolean {
  if (!oficioPedido) return true;
  if (!perfilOficios || perfilOficios.length === 0) return true;
  if (perfilOficios.includes("pedreiro")) return true;
  if (oficioPedido === "pedreiro") return true;
  return perfilOficios.includes(oficioPedido);
}
