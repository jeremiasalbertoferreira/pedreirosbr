import type { FaqItem } from "./tipos";

/** FAQPage com o mesmo texto que a página mostra. Só use com perguntas visíveis. */
export function faqJsonLd(url: string, itens: FaqItem[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    url,
    inLanguage: "pt-BR",
    mainEntity: itens.map((f) => ({
      "@type": "Question",
      name: f.pergunta,
      acceptedAnswer: { "@type": "Answer", text: f.resposta },
    })),
  };
}

/** HowTo com os passos que a página mostra, na mesma ordem. */
export function howToJsonLd(url: string, nome: string, passos: string[]) {
  return {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: nome,
    url,
    inLanguage: "pt-BR",
    step: passos.map((texto, i) => ({ "@type": "HowToStep", position: i + 1, text: texto })),
  };
}
