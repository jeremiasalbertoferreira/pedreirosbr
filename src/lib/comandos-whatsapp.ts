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

const RECEBER_PEDIDOS = new Set(["receber pedidos", "quero receber pedidos", "quero receber clientes", "receber clientes", "ativar pedidos"]);
const PARAR_PEDIDOS = new Set(["parar pedidos", "parar de receber pedidos", "nao quero receber pedidos", "pausar pedidos", "desativar pedidos"]);

/** Liga o recebimento de contatos de clientes pelo WhatsApp (opt-in do modelo novo). Frase inteira. */
export function ehComandoReceberPedidos(texto: string): boolean {
  return RECEBER_PEDIDOS.has(normalizarComando(texto));
}

/** Desliga o recebimento de contatos de clientes. Não cancela assinatura (para isso, CANCELAR ASSINATURA). */
export function ehComandoPararPedidos(texto: string): boolean {
  return PARAR_PEDIDOS.has(normalizarComando(texto));
}
