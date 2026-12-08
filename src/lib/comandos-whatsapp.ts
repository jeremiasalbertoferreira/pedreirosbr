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

const QUERO_ESTE = new Set([
  "quero este", "quero esse", "quero este pedido", "quero esse pedido",
  "quero este cliente", "quero esse cliente", "quero o contato", "quero o cliente",
]);
const NAO_QUERO = new Set([
  "nao quero", "nao quero este", "nao quero esse", "nao quero este pedido", "nao quero esse pedido",
  "nao quero este cliente", "recusar", "dispensar", "passar",
]);
const ASSINAR = new Set(["assinar", "quero assinar"]);
const CONFIRMAR_ASSINATURA = new Set(["confirmar assinatura", "confirmo assinatura"]);
const MEUS_PEDIDOS = new Set([
  "meus pedidos", "meus clientes", "minha situacao", "situacao", "status", "meu status", "meus creditos",
]);

/** QUERO ESTE: aceita a oferta paga de um cliente (modelo novo). Frase inteira; só isto inicia cobrança avulsa. */
export function ehComandoQueroEste(texto: string): boolean {
  return QUERO_ESTE.has(normalizarComando(texto));
}

/** NAO QUERO: recusa a oferta paga atual. NÃO desliga o recebimento (para isso, PARAR PEDIDOS). */
export function ehComandoNaoQuero(texto: string): boolean {
  return NAO_QUERO.has(normalizarComando(texto));
}

/** ASSINAR: inicia a assinatura mensal (mostra o valor e pede confirmação). */
export function ehComandoAssinar(texto: string): boolean {
  return ASSINAR.has(normalizarComando(texto));
}

/** CONFIRMAR ASSINATURA: confirma o valor exibido e emite a assinatura. Frase inteira. */
export function ehComandoConfirmarAssinatura(texto: string): boolean {
  return CONFIRMAR_ASSINATURA.has(normalizarComando(texto));
}

/** MEUS PEDIDOS: resumo da situação (grátis restantes, assinatura, oferta pendente). */
export function ehComandoMeusPedidos(texto: string): boolean {
  return MEUS_PEDIDOS.has(normalizarComando(texto));
}

const MEU_LINK = new Set([
  "meu link", "meu link pessoal", "meu anuncio", "meu anuncio pronto", "anuncio", "anuncio pronto",
  "divulgar meu perfil", "compartilhar meu perfil", "link do perfil",
]);
/** MEU LINK (fase 10): devolve o link pessoal /ir/[slug], o texto pronto e o cartão para divulgar. Frase inteira. */
export function ehComandoMeuLink(texto: string): boolean {
  return MEU_LINK.has(normalizarComando(texto));
}

const ORCAMENTO = new Set([
  "orcamento", "orcamento pdf", "gerar orcamento", "gerar orcamento em pdf", "fazer orcamento", "criar orcamento",
]);
/** ORCAMENTO (fase 10): devolve o link mágico para a área logada, onde o pedreiro gera o orçamento em PDF. Frase inteira. */
export function ehComandoOrcamento(texto: string): boolean {
  return ORCAMENTO.has(normalizarComando(texto));
}

const PAINEL = new Set(["painel", "painel operador", "abrir painel"]);
/** PAINEL (fase 7): o operador dono pede o link de acesso ao painel. Frase inteira. */
export function ehComandoPainel(texto: string): boolean {
  return PAINEL.has(normalizarComando(texto));
}
