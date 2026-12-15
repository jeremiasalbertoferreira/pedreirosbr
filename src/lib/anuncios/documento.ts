/**
 * CNPJ do anunciante (fase 20): aceita o formato numérico clássico (14 dígitos) E o novo formato
 * ALFANUMÉRICO em vigor desde jul/2026 (12 caracteres [0-9A-Z] + 2 dígitos verificadores), com o cálculo
 * dos DVs pelo valor ASCII − 48 (regra da Receita). O algoritmo é o mesmo para os dois: para dígitos,
 * ASCII − 48 dá 0-9, então o numérico é um caso particular do alfanumérico. Recebe o valor NORMALIZADO.
 */

/** Normaliza: maiúsculas e só [0-9A-Z]. Devolve a string normalizada (não garante tamanho). */
export function normalizarCnpjAnuncio(input: string | null | undefined): string {
  return String(input ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}

function valorCaractere(c: string): number {
  return c.charCodeAt(0) - 48; // '0'..'9' → 0..9 ; 'A'..'Z' → 17..42
}

function digitoCnpj(base: string, pesos: number[]): number {
  const soma = pesos.reduce((s, peso, i) => s + valorCaractere(base[i]) * peso, 0);
  const resto = soma % 11;
  return resto < 2 ? 0 : 11 - resto;
}

const PESOS_1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
const PESOS_2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

/**
 * Valida o CNPJ (numérico ou alfanumérico) já NORMALIZADO: 12 caracteres [0-9A-Z] + 2 dígitos. Rejeita
 * repetição trivial (todos iguais) e DVs incorretos. Um documento que não confere nunca chega ao Asaas.
 */
export function cnpjAnuncianteValido(cnpj: string): boolean {
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj)) return false;
  if (/^(.)\1{13}$/.test(cnpj)) return false;
  const d1 = digitoCnpj(cnpj, PESOS_1);
  const d2 = digitoCnpj(cnpj, PESOS_2);
  return d1 === Number(cnpj[12]) && d2 === Number(cnpj[13]);
}

/**
 * CNPJ mascarado para exposição (API/MCP): revela só os 2 primeiros e os 2 últimos caracteres, nunca o meio.
 * Mantém o formato com asteriscos no miolo. Recebe o valor normalizado (14 chars); fora do formato vira "***".
 */
export function mascararCnpj(cnpj: string | null | undefined): string {
  const c = normalizarCnpjAnuncio(cnpj);
  if (c.length !== 14) return "***";
  return `${c.slice(0, 2)}.***.***/****-${c.slice(12)}`;
}
