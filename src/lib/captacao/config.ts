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

// --------------------------------------------------------------------------
// Fase 17 — modelos à Meta e recrutamento automático (número SEPARADO)
// --------------------------------------------------------------------------

/** Nome do modelo da lista ao operador (UTILITY, 4 parâmetros). Sobrescrevível por env. */
export function templateCaptacaoOperador(env: Env = process.env): string {
  const v = (env.WHATSAPP_TEMPLATE_CAPTACAO_OPERADOR ?? "").trim();
  return v || "captacao_candidatos_operador";
}

/** Nome do modelo do convite ao candidato (MARKETING, 2 parâmetros + 2 botões). Sobrescrevível por env. */
export function templateRecrutamento(env: Env = process.env): string {
  const v = (env.WHATSAPP_TEMPLATE_RECRUTAMENTO ?? "").trim();
  return v || "convite_profissional_captacao";
}

/**
 * Recrutamento automático LIGADO? Padrão DESLIGADO (fail-closed): só "true" (qualquer caixa) liga. Mesmo
 * ligado, nada é enviado a candidato sem WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID (ver numeroRecrutamento).
 */
export function recrutamentoHabilitado(env: Env = process.env): boolean {
  return (env.CAPTACAO_RECRUTAMENTO_HABILITADO ?? "").trim().toLowerCase() === "true";
}

/**
 * phone_number_id do número de RECRUTAMENTO (número separado, na mesma WABA). Ausente/vazio → undefined:
 * NADA é enviado a candidato. NUNCA é o número oficial — se for igual ao WHATSAPP_PHONE_NUMBER_ID, também
 * devolve undefined (trava inviolável: o oficial jamais contata candidato).
 */
export function numeroRecrutamento(env: Env = process.env): string | undefined {
  const id = (env.WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID ?? "").trim();
  if (!id) return undefined;
  const oficial = (env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  if (oficial && id === oficial) return undefined; // nunca o oficial
  return id;
}

/** Recrutamento efetivo: flag ligada E número separado configurado (diferente do oficial). */
export function recrutamentoAtivo(env: Env = process.env): boolean {
  return recrutamentoHabilitado(env) && !!numeroRecrutamento(env);
}

/** Motivo pelo qual o recrutamento não envia (para o painel/eventos, sem PII). null = ativo. */
export function recrutamentoMotivoDesligado(env: Env = process.env): "flag" | "recrutamento_sem_numero" | null {
  if (!recrutamentoHabilitado(env)) return "flag";
  if (!numeroRecrutamento(env)) return "recrutamento_sem_numero";
  return null;
}

/** Teto de convites por dia (dia em America/Sao_Paulo). Padrão 20; faixa 1–100; inválido → 20. */
export function recrutamentoMaxDia(env: Env = process.env): number {
  const raw = env.CAPTACAO_RECRUTAMENTO_MAX_DIA;
  if (raw === undefined || raw.trim() === "") return 20;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : 20;
}

/** Janela de horário (Brasília) em que o convite pode sair, como [inicio, fim). Padrão 8–20; inválido → 8–20. */
export function recrutamentoHorario(env: Env = process.env): { inicio: number; fim: number } {
  const raw = (env.CAPTACAO_RECRUTAMENTO_HORARIO ?? "").trim();
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(raw);
  if (!m) return { inicio: 8, fim: 20 };
  const inicio = Number(m[1]);
  const fim = Number(m[2]);
  if (!Number.isInteger(inicio) || !Number.isInteger(fim) || inicio < 0 || fim > 24 || inicio >= fim) return { inicio: 8, fim: 20 };
  return { inicio, fim };
}
