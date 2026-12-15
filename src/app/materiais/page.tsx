import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../oficios";
import { JsonLd } from "../../components/JsonLd";
import { KITS_LISTA } from "../../lib/materiais-kit/conteudo";

export const metadata: Metadata = {
  title: "Kits de materiais por serviço de obra",
  description: "O que comprar para cada serviço: materiais, ferramentas e EPI de reboco, muro, pintura e telhado, com o consumo por m² das calculadoras.",
  alternates: { canonical: `${SITE_URL}/materiais` },
};

export default function MateriaisIndex() {
  return (
    <div className="space-y-8 py-8 sm:py-10">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: "Kits de materiais por serviço",
          url: `${SITE_URL}/materiais`,
          itemListElement: KITS_LISTA.map((k, i) => ({
            "@type": "ListItem", position: i + 1, name: `Kit de ${k.nome.toLowerCase()}`, url: `${SITE_URL}/materiais/${k.servico}`,
          })),
        }}
      />
      <div data-answer-block>
        <h1 className="font-display text-3xl font-extrabold text-ink">Kits de materiais por serviço</h1>
        <p className="mt-2 text-ink-soft">
          O que é preciso para cada serviço — materiais, ferramentas e equipamentos de proteção —, com o consumo
          por m² das próprias calculadoras. Útil para planejar a compra. Para a quantidade exata da sua obra, use a calculadora.
        </p>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2">
        {KITS_LISTA.map((k) => (
          <li key={k.servico}>
            <Link href={`/materiais/${k.servico}`} className="block rounded-2xl border border-ink/10 bg-white p-5 hover:border-accent/40">
              <h2 className="font-display text-lg font-bold text-ink">Kit de {k.nome.toLowerCase()}</h2>
              <p className="mt-1 text-sm text-ink-soft">{k.descricao}</p>
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-sm text-ink-soft">
        Veja também as <Link href="/calculadoras" className="font-semibold text-accent-dark underline">calculadoras de obra</Link> para
        quantidades e estimativas de preço.
      </p>
    </div>
  );
}
