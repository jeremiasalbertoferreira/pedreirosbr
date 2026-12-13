/**
 * Captação sob demanda (fase 15) — configuração.
 *
 * Quando um pedido autorizado cai numa cidade SEM profissional apto, o sistema busca sozinho,
 * de forma assíncrona, candidatos locais na Google Places API e entrega ao OPERADOR os melhores
 * com link wa.me pronto. O operador decide chamar; NADA é enviado automaticamente a candidato.
 *
 * Todas as variáveis têm padrão seguro (parse fail-closed). Sem GOOGLE_PLACES_API_KEY o recurso
 * fica DESLIGADO sem erro: o aviso ao operador de hoje continua saindo exatamente igual.
 *
 * Ver docs/CAPTACAO_SOB_DEMANDA.md.
 */

type Env = Record<string, string | undefined>;

/** Modelos de cobrança reconhecidos — escolhem SÓ o texto da oferta do convite e a medição. */
export const MODELOS_COBRANCA = ["first_lead_free", "per_lead", "subscription", "percentage"] as const;
export type ModeloCobranca = (typeof MODELOS_COBRANCA)[number];

/**
 * Captação ligada? Padrão LIGADA, mas sem efeito algum se a chave do Places não existir. Só "false"
 * (qualquer caixa) desliga explicitamente; qualquer outro valor mantém ligado.
 */
export function captacaoHabilitada(env: Env = process.env): boolean {
  return (env.CAPTACAO_SOB_DEMANDA_HABILITADA ?? "").trim().toLowerCase() !== "false";
}

/** A chave oficial do Google Places. Ausente/vazia = recurso desligado (sem erro). Nunca logada. */
export function googlePlacesApiKey(env: Env = process.env): string | undefined {
  const k = (env.GOOGLE_PLACES_API_KEY ?? "").trim();
  return k || undefined;
}

/** Captação efetiva: ligada E com chave configurada. Sem isso, não busca nada. */
export function captacaoAtiva(env: Env = process.env): boolean {
  return captacaoHabilitada(env) && !!googlePlacesApiKey(env);
}

/** Validade do cache da busca do Places, em dias. Padrão 30 (teto dos termos do Google). Faixa 1..30. */
export function captacaoCacheDias(env: Env = process.env): number {
  const raw = env.CAPTACAO_CACHE_DIAS;
  if (raw === undefined || raw.trim() === "") return 30;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : 30;
}

/** Modelo de cobrança usado SÓ para o texto da oferta do convite e a medição. Valor inválido → padrão. */
export function captacaoModeloCobranca(env: Env = process.env): ModeloCobranca {
  const v = (env.CAPTACAO_MODELO_COBRANCA ?? "").trim().toLowerCase();
  return (MODELOS_COBRANCA as readonly string[]).includes(v) ? (v as ModeloCobranca) : "first_lead_free";
}

/** Tempo máximo (ms) de cada chamada ao Places antes de abortar. Fixo e curto: fail-safe. */
export const CAPTACAO_TIMEOUT_MS = 8_000;

/** Quantos candidatos no máximo entregamos ao operador. */
export const CAPTACAO_MAX_CANDIDATOS = 5;
