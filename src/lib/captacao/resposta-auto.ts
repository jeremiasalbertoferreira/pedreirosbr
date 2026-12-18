/**
 * Classificação de respostas recebidas NO NÚMERO DE RECRUTAMENTO (fase 22).
 *
 * Problema real (Santos, 17/12): dois candidatos "responderam" em 5-10 s com mensagens automáticas de
 * WhatsApp Business (saudação/ausência), em rajada de ~1 s, e foram marcados como `interessado`, disparando
 * o link de cadastro indevidamente. Aqui ficam funções PURAS (fáceis de testar) que separam:
 *
 *  - Resposta automática óbvia de WhatsApp Business (saudação/ausência/menu) → NÃO é interesse.
 *  - Rajada/saudação longa logo após o convite (poucos segundos) sem sinal claro de interesse → automática.
 *  - Interesse genuíno (sim, quero, como funciona, pode mandar, ...) → SEMPRE preservado, mesmo rápido/curto.
 *
 * O opt-out (SAIR) é tratado ANTES, no chamador, com prioridade máxima (ver recrutamento.ts). Nada aqui
 * toca rede, banco ou PII — só analisa o texto e um pequeno contexto de tempo.
 */

/** Normaliza: sem acento, minúsculas, espaços colapsados, sem bordas. */
export function normalizarTextoResposta(texto: string): string {
  return (texto || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Sinais claros de interesse humano (pt-BR). Têm PRIORIDADE sobre a heurística de rajada: um "sim"/"quero"
 * em 3 segundos continua sendo interesse. Lista conservadora de expressões típicas de quem quer o cadastro.
 */
const INTERESSE_RE: RegExp[] = [
  /\bsim\b/,
  /\bquero\b/,
  /\bqueria\b/,
  /\baceito\b/,
  /\btenho interesse\b/,
  /\binteresse\b/,
  /\binteressad/,          // interessado/interessada
  /\bpode mandar\b/,
  /\bpode enviar\b/,
  /\bpode passar\b/,
  /\bmanda o?\s*link\b/,
  /\bmanda ai\b/,
  /\bme manda\b/,
  /\bme envia\b/,
  /\bme passa\b/,
  /\bcomo funciona\b/,
  /\bcomo faco\b/,
  /\bcomo e\b/,
  /\bquero receber\b/,
  /\bquero saber\b/,
  /\btenho sim\b/,
  /\bclaro\b/,
  /\bbora\b/,
  /\bvamos\b/,
  /\bperfeito\b/,
  /\bcadastr/,             // cadastrar/cadastro
];

/** O texto expressa interesse humano claro? */
export function ehInteresseGenuino(texto: string): boolean {
  const norm = normalizarTextoResposta(texto);
  if (!norm) return false;
  return INTERESSE_RE.some((re) => re.test(norm));
}

/**
 * Frases típicas de resposta AUTOMÁTICA de WhatsApp Business (saudação/ausência/menu), em pt-BR, já sem
 * acento. Detectadas em qualquer momento (não dependem de tempo). Conservadoras: nada que um pedreiro
 * escreveria naturalmente ao demonstrar interesse.
 */
const AUTOMATICA_RE: RegExp[] = [
  /mensagem automatica/,
  /resposta automatica/,
  /atendimento automatico/,
  /obrigad[oa] por entrar em contato/,
  /agradecemos (o |seu )?contato/,
  /obrigad[oa] pelo contato/,
  /agradec[oe] (o |seu )?contato/,
  /no momento nao podemos atender/,
  /nao podemos atender/,
  /nao estamos disponiveis/,
  /estamos ausentes/,
  /estamos fora/,
  /fora do (nosso )?horario/,
  /horario de atendimento/,
  /horario comercial/,
  /em breve retornaremos/,
  /retornaremos (o |seu )?contato/,
  /assim que possivel/,
  /ja (vamos|vou) te atender/,
  /logo retornaremos/,
  /aguarde um momento/,
  /aguarde que/,
  /como podemos (te )?ajudar/,
  /como posso (te )?ajudar/,
  /seja bem[- ]?vindo/,
  /bem[- ]?vindo a/,
  /digite \d/,
  /escolha uma opcao/,
  /selecione uma opcao/,
  /menu principal/,
];

/** O texto é, pelo conteúdo, uma resposta automática óbvia de WhatsApp Business? */
export function ehRespostaAutomaticaObvia(texto: string): boolean {
  const norm = normalizarTextoResposta(texto);
  if (!norm) return false;
  return AUTOMATICA_RE.some((re) => re.test(norm));
}

/** Contexto de tempo para a heurística de rajada/saudação logo após o convite. */
export interface ContextoResposta {
  /** Segundos desde o envio do convite (contatadoEm). null/undefined = desconhecido (sem convite rastreado). */
  segundosDesdeConvite?: number | null;
  /** Houve outra mensagem deste telefone há ~1-2 s (rajada típica de autoresponder)? */
  rajada?: boolean;
}

/** Janela (s) em que uma saudação longa/rajada logo após o convite é tratada como automática. */
export const JANELA_RAJADA_SEGUNDOS = 20;
/** A partir deste tamanho, uma mensagem sem sinal de interesse logo após o convite é "saudação longa". */
export const TAMANHO_SAUDACAO_LONGA = 80;

/**
 * Decisão central (fase 22): a resposta deve ser tratada como AUTOMÁTICA (não é interesse)?
 *
 * Ordem:
 *  1. Interesse genuíno claro → NUNCA automática (preserva "sim"/"quero"/"como funciona", mesmo rápido).
 *  2. Frase automática óbvia → automática.
 *  3. Logo após o convite (<= 20 s) e (rajada OU saudação longa) sem interesse → automática.
 *  4. Caso contrário → não automática (mantém o comportamento atual de tratar como interesse).
 */
export function ehRespostaAutomaticaWhatsapp(texto: string, contexto: ContextoResposta = {}): boolean {
  if (ehInteresseGenuino(texto)) return false;            // (1) interesse sempre vence
  if (ehRespostaAutomaticaObvia(texto)) return true;      // (2) conteúdo típico de autoresponder
  const norm = normalizarTextoResposta(texto);
  const s = contexto.segundosDesdeConvite;
  const logoAposConvite = typeof s === "number" && s >= 0 && s <= JANELA_RAJADA_SEGUNDOS;
  if (logoAposConvite && (contexto.rajada === true || norm.length >= TAMANHO_SAUDACAO_LONGA)) return true; // (3)
  return false;                                            // (4)
}
