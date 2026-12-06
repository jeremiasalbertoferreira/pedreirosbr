/**
 * Consentimento de cookies e tecnologias semelhantes (LGPD). Roda só no navegador.
 *
 * Duas categorias opcionais, ambas negadas até o visitante aceitar:
 *  - medicao: registrar origem do tráfego e cliques em links de afiliado (nosso servidor, sem cookie);
 *  - publicidade: carregar o script do Google AdSense, que grava os próprios cookies.
 * A escolha fica no armazenamento local do navegador, não vai ao servidor e vale por 180 dias.
 */

export const CHAVE_CONSENTIMENTO = "pbr_consentimento";
export const EVENTO_CONSENTIMENTO = "pbr:consentimento";
export const EVENTO_ABRIR_PREFERENCIAS = "pbr:abrir-preferencias";
export const VERSAO_CONSENTIMENTO = 1;
const VALIDADE_MS = 180 * 24 * 60 * 60 * 1000;

/** `oferecidas`: categorias que o banner perguntou na época. Se depois uma categoria nova for ligada, o banner volta a perguntar. */
export type Consentimento = { v: number; ts: number; medicao: boolean; publicidade: boolean; oferecidas: string[] };

/** Interpreta o valor guardado. Texto inválido, versão antiga ou prazo vencido = sem decisão (null). */
export function interpretarConsentimento(bruto: string | null | undefined, agora = Date.now()): Consentimento | null {
  if (!bruto) return null;
  try {
    const x = JSON.parse(bruto);
    if (!x || typeof x !== "object" || x.v !== VERSAO_CONSENTIMENTO) return null;
    if (typeof x.ts !== "number" || agora - x.ts > VALIDADE_MS || x.ts > agora + 60_000) return null;
    const oferecidas = Array.isArray(x.oferecidas) ? x.oferecidas.filter((c: unknown) => c === "medicao" || c === "publicidade") : [];
    return { v: x.v, ts: x.ts, medicao: x.medicao === true, publicidade: x.publicidade === true, oferecidas };
  } catch {
    return null;
  }
}

export function lerBruto(): string | null {
  try { return window.localStorage.getItem(CHAVE_CONSENTIMENTO); } catch { return null; }
}

export function gravarConsentimento(escolha: { medicao: boolean; publicidade: boolean }, oferecidas: string[]) {
  const valor: Consentimento = { v: VERSAO_CONSENTIMENTO, ts: Date.now(), ...escolha, oferecidas };
  try { window.localStorage.setItem(CHAVE_CONSENTIMENTO, JSON.stringify(valor)); } catch { /* navegador bloqueou: vale só nesta página */ }
  window.dispatchEvent(new Event(EVENTO_CONSENTIMENTO));
  return valor;
}

/** A escolha guardada cobre tudo o que o banner pergunta hoje? */
export function cobreCategorias(c: Consentimento | null, categorias: { medicao: boolean; publicidade: boolean }) {
  if (!c) return false;
  return (!categorias.medicao || c.oferecidas.includes("medicao")) && (!categorias.publicidade || c.oferecidas.includes("publicidade"));
}

export function consentimentoAtual(): Consentimento | null {
  return interpretarConsentimento(lerBruto());
}

export function abrirPreferenciasDeCookies() {
  window.dispatchEvent(new Event(EVENTO_ABRIR_PREFERENCIAS));
}
