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

const CLIENTE_NAO_RESPONDEU = new Set([
  "cliente nao respondeu", "o cliente nao respondeu", "cliente nao respondeu nada",
  "cliente nao retornou", "cliente sumiu", "nao respondeu",
]);
/** CLIENTE NAO RESPONDEU (fase 12): pede o crédito automático de um contato pago sem resposta. Frase inteira. */
export function ehComandoClienteNaoRespondeu(texto: string): boolean {
  return CLIENTE_NAO_RESPONDEU.has(normalizarComando(texto));
}

/**
 * INDICADO POR <slug> (fase 12): registra quem indicou este profissional (antes de publicar o perfil).
 * Devolve o slug normalizado (minúsculas, só [a-z0-9-]), ou null se não é o comando / slug inválido.
 */
export function lerIndicadoPor(texto: string): string | null {
  const semAcento = texto.normalize("NFD").replace(/\p{M}/gu, "").trim();
  const m = /^indicad[oa]\s+por[\s:]+([a-z0-9-]{3,80})\s*$/i.exec(semAcento);
  return m ? m[1].toLowerCase() : null;
}

const EXTRAS = new Set(["extras", "extra", "meus extras", "ver extras"]);
/** EXTRAS (fase 19): lista os extras pagos opcionais (destaque, prioridade, selo). Frase inteira. */
export function ehComandoExtras(texto: string): boolean {
  return EXTRAS.has(normalizarComando(texto));
}

const DESTAQUE = new Set(["destaque", "quero destaque", "destaque na cidade"]);
const PRIORIDADE = new Set(["prioridade", "quero prioridade", "prioridade no raio"]);
const SELO = new Set(["selo", "quero selo", "selo de identidade", "identidade conferida"]);
/** DESTAQUE/PRIORIDADE/SELO (fase 19): pede um extra. Devolve o tipo ou null. Frase inteira. */
export function lerComandoExtra(texto: string): "DESTAQUE" | "PRIORIDADE" | "SELO" | null {
  const n = normalizarComando(texto);
  if (DESTAQUE.has(n)) return "DESTAQUE";
  if (PRIORIDADE.has(n)) return "PRIORIDADE";
  if (SELO.has(n)) return "SELO";
  return null;
}

const SIM_EXTRA = new Set(["sim", "confirmar", "confirmo", "quero sim", "sim quero", "confirmar extra"]);
/** SIM (fase 19): confirma a compra de um extra pendente. Frase inteira. */
export function ehComandoSimExtra(texto: string): boolean {
  return SIM_EXTRA.has(normalizarComando(texto));
}

const PAINEL = new Set(["painel", "painel operador", "abrir painel"]);
/** PAINEL (fase 7): o operador dono pede o link de acesso ao painel. Frase inteira. */
export function ehComandoPainel(texto: string): boolean {
  return PAINEL.has(normalizarComando(texto));
}
