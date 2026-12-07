/**
 * Texto e parâmetros do aviso interno ao operador sobre pedido autorizado.
 * Independente do modelo "novo_lead", escrito para o profissional da cidade.
 */
export type SituacaoCidadeOperador = "sem_cadastro" | "sem_ativo" | "com_ativo";

export function situacaoAvisoOperador(opts: {
  profissionaisCadastrados: number;
  temAssinanteAtivo: boolean;
}): SituacaoCidadeOperador {
  if (opts.temAssinanteAtivo) return "com_ativo";
  if (opts.profissionaisCadastrados > 0) return "sem_ativo";
  return "sem_cadastro";
}

export function linhaSituacaoOperador(situacao: SituacaoCidadeOperador, cidade: string): string {
  if (situacao === "com_ativo") return `Há profissional ativo em ${cidade}.`;
  if (situacao === "sem_ativo") return `Não há profissional ativo em ${cidade}.`;
  return `Não há profissional cadastrado em ${cidade}.`;
}

export function acaoSugeridaOperador(situacao: SituacaoCidadeOperador): string {
  if (situacao === "com_ativo") return "O pedido também pode ser encaminhado ao profissional da cidade.";
  if (situacao === "sem_ativo") return "Fale com o cliente ou acompanhe a fila da cidade.";
  return "Fale com o cliente ou procure um profissional para a cidade.";
}

export function nomeModeloAvisoOperador(): string {
  return process.env.WHATSAPP_TEMPLATE_ALERT ?? "aviso_operador";
}

export function montarAvisoOperador(opts: {
  cidade: string;
  resumo: string;
  whatsappCliente: string;
  situacao: SituacaoCidadeOperador;
}) {
  const cidade = opts.cidade.slice(0, 200);
  const resumo = opts.resumo.slice(0, 500);
  const whatsappCliente = opts.whatsappCliente.slice(0, 20);
  const situacao = linhaSituacaoOperador(opts.situacao, cidade).slice(0, 200);
  const acao = acaoSugeridaOperador(opts.situacao).slice(0, 200);
  const texto = [
    "Aviso ao operador — PedreirosBR.",
    "",
    situacao,
    "",
    resumo,
    `WhatsApp do cliente: ${whatsappCliente}`,
    "",
    `O cliente autorizou o compartilhamento deste contato. ${acao} Use somente para este atendimento.`,
  ].join("\n");
  return {
    template: nomeModeloAvisoOperador(),
    parametros: [
      { type: "text" as const, text: situacao },
      { type: "text" as const, text: resumo },
      { type: "text" as const, text: whatsappCliente },
      { type: "text" as const, text: acao },
    ],
    texto,
  };
}
