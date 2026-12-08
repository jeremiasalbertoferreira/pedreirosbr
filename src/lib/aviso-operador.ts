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

/**
 * Modelo do aviso de FOTO (fora da janela de 24h). NÃO reutiliza "aviso_operador", cujo corpo aprovado
 * fala em consentimento do cliente para compartilhar contato — texto falso num aviso de foto. Usa um
 * modelo próprio (padrão "aviso_operador_foto"); enquanto ele não estiver aprovado na Meta, o aviso
 * fora da janela fica em revisão na outbox (o aviso dentro da janela é texto livre e não depende dele).
 */
export function nomeModeloAvisoOperadorFoto(): string {
  return process.env.WHATSAPP_TEMPLATE_ALERT_FOTO ?? "aviso_operador_foto";
}

/**
 * Aviso ao operador de que há uma FOTO de perfil para moderar. Texto livre (dentro da janela de 24h
 * do operador). Não contém dados do cliente nem os bytes da imagem: só o código curto da foto.
 */
export function textoAvisoFotoLivre(codigo: string, previewUrl?: string): string {
  const c = codigo.slice(0, 16);
  return [
    "Aviso ao operador — PedreirosBR.",
    "",
    "Há uma nova foto de perfil para moderar.",
    `Código da foto: ${c}`,
    ...(previewUrl ? ["", `Prévia (privada, vence em 72 h): ${previewUrl}`] : []),
    "",
    `Confira a foto antes de publicar. Para publicar: APROVAR FOTO ${c}. Para recusar/remover: REMOVER FOTO ${c}.`,
  ].join("\n");
}

/**
 * Mesma informação pelo modelo aprovado aviso_operador (fora da janela de 24h). Parâmetros curtos e
 * sem telefone de cliente. O link de prévia vai no último parâmetro para o operador conferir a foto
 * antes de decidir (o operador abre o link e só então aprova/remove).
 */
export function montarAvisoOperadorFoto(codigo: string, previewUrl?: string) {
  const c = codigo.slice(0, 16);
  const situacao = "Nova foto de perfil para moderar.";
  const resumo = `Foto ${c} aguardando moderação.`;
  const acao = previewUrl
    ? `Prévia: ${previewUrl} — depois APROVAR FOTO ${c} ou REMOVER FOTO ${c}.`
    : `Responda APROVAR FOTO ${c} ou REMOVER FOTO ${c}.`;
  return {
    template: nomeModeloAvisoOperadorFoto(),
    parametros: [
      { type: "text" as const, text: situacao },
      { type: "text" as const, text: resumo },
      { type: "text" as const, text: "-" },
      { type: "text" as const, text: acao },
    ],
  };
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
