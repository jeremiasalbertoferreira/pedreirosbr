/**
 * Erros estáveis e documentados da API/MCP do anunciante (fase 21). Resposta sempre { erro: { codigo,
 * mensagem } }, SEM stack e SEM detalhe interno. Os códigos são estáveis (parte do contrato público).
 */

export type CodigoErro =
  | "desligado"
  | "nao_autenticado"
  | "sem_escopo"
  | "limite_de_taxa"
  | "nao_encontrado"
  | "entrada_invalida"
  | "metodo_nao_suportado"
  | "idempotencia_em_conflito"
  | "indisponivel"
  | "erro_interno";

const STATUS: Record<CodigoErro, number> = {
  desligado: 404,
  nao_autenticado: 401,
  sem_escopo: 403,
  limite_de_taxa: 429,
  nao_encontrado: 404,
  entrada_invalida: 422,
  metodo_nao_suportado: 405,
  idempotencia_em_conflito: 409,
  indisponivel: 503,
  erro_interno: 500,
};

const MENSAGEM: Record<CodigoErro, string> = {
  desligado: "A API de anúncios está desligada.",
  nao_autenticado: "Chave de API ausente ou inválida. Crie uma chave em /anuncie/painel (seção API e agentes de IA).",
  sem_escopo: "A chave não tem escopo de gestão para esta operação.",
  limite_de_taxa: "Muitas requisições. Tente novamente em instantes.",
  nao_encontrado: "Recurso não encontrado.",
  entrada_invalida: "Entrada inválida.",
  metodo_nao_suportado: "Método não suportado.",
  idempotencia_em_conflito: "Idempotency-Key já usada com outra requisição.",
  indisponivel: "Operação indisponível no momento.",
  erro_interno: "Erro interno.",
};

export class ApiErro extends Error {
  codigo: CodigoErro;
  status: number;
  mensagemPublica: string;
  constructor(codigo: CodigoErro, mensagem?: string) {
    super(mensagem ?? MENSAGEM[codigo]);
    this.codigo = codigo;
    this.status = STATUS[codigo];
    this.mensagemPublica = mensagem ?? MENSAGEM[codigo];
  }
}

export function corpoErro(codigo: CodigoErro, mensagem?: string): { erro: { codigo: CodigoErro; mensagem: string } } {
  return { erro: { codigo, mensagem: mensagem ?? MENSAGEM[codigo] } };
}

export function statusDoCodigo(codigo: CodigoErro): number {
  return STATUS[codigo];
}
