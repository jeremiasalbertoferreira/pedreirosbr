export type FaqItem = { pergunta: string; resposta: string };

/** Conteúdo editorial de uma calculadora, escrito à mão a partir das fórmulas e coeficientes do próprio código. */
export type ConteudoCalculadora = {
  faq: FaqItem[];
  dicas: string[];
};
