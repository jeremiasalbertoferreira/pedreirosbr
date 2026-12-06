/** Caixa, acentos, espaços repetidos e pontuação final não mudam o comando. */
export function normalizarComando(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\s+/g, " ").trim().replace(/[!.?]+$/, "").trim();
}

const CANCELAMENTO = new Set(["cancelar assinatura", "cancelar", "confirmar cancelamento"]);

/**
 * Comando de cancelamento da assinatura: a frase inteira, nada além dela.
 * "Quero cancelar" ou "cancelar pedido" não encerram contrato.
 * CONFIRMAR CANCELAMENTO continua aceito por compatibilidade com o fluxo antigo.
 */
export function ehComandoCancelamento(texto: string): boolean {
  return CANCELAMENTO.has(normalizarComando(texto));
}
