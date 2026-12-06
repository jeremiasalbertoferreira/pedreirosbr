import type { FaqItem } from "../lib/conteudo/tipos";

/** Perguntas frequentes visíveis. O JSON-LD (faqJsonLd) usa exatamente o mesmo texto. */
export function PerguntasFrequentes({ itens, titulo = "Perguntas frequentes" }: { itens: FaqItem[]; titulo?: string }) {
  if (itens.length === 0) return null;
  return (
    <section aria-labelledby="perguntas-frequentes" className="rounded-xl bg-white p-6">
      <h2 id="perguntas-frequentes" className="text-lg font-bold text-neutral-900">{titulo}</h2>
      <dl className="mt-3 space-y-4">
        {itens.map((f) => (
          <div key={f.pergunta}>
            <dt className="font-semibold text-neutral-900">{f.pergunta}</dt>
            <dd className="mt-1 text-sm leading-relaxed text-neutral-700">{f.resposta}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function DicasDeUso({ dicas }: { dicas: string[] }) {
  if (dicas.length === 0) return null;
  return (
    <section className="rounded-xl bg-white p-6">
      <h2 className="text-lg font-bold text-neutral-900">Dicas antes de comprar ou contratar</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-neutral-700">
        {dicas.map((d) => <li key={d}>{d}</li>)}
      </ul>
    </section>
  );
}
