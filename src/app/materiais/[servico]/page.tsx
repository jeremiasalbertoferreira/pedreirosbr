import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SITE_URL } from "../../../oficios";
import { JsonLd } from "../../../components/JsonLd";
import { AdSlot } from "../../../components/AdSlot";
import { MateriaisParaObra } from "../../../components/MateriaisParaObra";
import AnuncioNativo from "../../../components/AnuncioNativo";
import { PerguntasFrequentes } from "../../../components/BlocosDeConteudo";
import { faqJsonLd } from "../../../lib/conteudo/schema";
import { lerConfigMonetizacao } from "../../../lib/monetizacao/config";
import type { MaterialBusca } from "../../../lib/monetizacao/afiliados";
import { KITS_LISTA, getKit, type KitItem } from "../../../lib/conteudo/kits";

export function generateStaticParams() {
  return KITS_LISTA.map((k) => ({ servico: k.servico }));
}

export async function generateMetadata({ params }: { params: Promise<{ servico: string }> }): Promise<Metadata> {
  const { servico } = await params;
  const kit = getKit(servico);
  if (!kit) return {};
  return { title: kit.titulo, description: kit.descricao, alternates: { canonical: `${SITE_URL}/materiais/${kit.servico}` } };
}

/** Item do kit → MaterialBusca do bloco de lojas (o consumo vira o texto entre parênteses). */
const paraBusca = (i: KitItem): MaterialBusca => ({ rotulo: i.nome, curto: i.curto, termo: i.termo, ...(i.consumo ? { quantidade: i.consumo } : {}) });

const NOTA_KIT = "Consumos por m² ou por unidade da própria calculadora; marcas, modelos e preços variam. Confira a embalagem e a especificação antes de comprar.";

export default async function KitPage({ params }: { params: Promise<{ servico: string }> }) {
  const { servico } = await params;
  const kit = getKit(servico);
  if (!kit) notFound();

  const url = `${SITE_URL}/materiais/${kit.servico}`;
  const { afiliados } = lerConfigMonetizacao();

  return (
    <div className="space-y-8 py-8 sm:py-10">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "PedreirosBR", item: SITE_URL },
              { "@type": "ListItem", position: 2, name: "Materiais por serviço", item: `${SITE_URL}/materiais` },
              { "@type": "ListItem", position: 3, name: `Kit de ${kit.nome.toLowerCase()}`, item: url },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "ItemList",
            name: `Materiais para ${kit.nome.toLowerCase()}`,
            url,
            itemListElement: kit.materiais.map((m, i) => ({ "@type": "ListItem", position: i + 1, name: m.nome })),
          },
          faqJsonLd(url, kit.faq),
        ]}
      />

      <div data-answer-block>
        <h1 className="font-display text-3xl font-extrabold text-ink">{kit.h1}</h1>
        <p className="mt-2 text-ink-soft">{kit.intro}</p>
        <div className="mt-4">
          <Link href={`/calculadoras/${kit.servico}`} className="inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-semibold text-white hover:bg-accent-dark">
            Calcule a quantidade para a sua obra
          </Link>
        </div>
      </div>

      <section>
        <h2 className="text-lg font-bold text-ink">Materiais</h2>
        <MateriaisParaObra materiais={kit.materiais.map(paraBusca)} afiliados={afiliados} calculadora={kit.servico} titulo="Materiais" mostrarSemAfiliado notaRodape={NOTA_KIT} />
      </section>

      <section>
        <h2 className="text-lg font-bold text-ink">Ferramentas</h2>
        <MateriaisParaObra materiais={kit.ferramentas.map(paraBusca)} afiliados={afiliados} calculadora={kit.servico} titulo="Ferramentas" mostrarSemAfiliado notaRodape={NOTA_KIT} />
      </section>

      <section>
        <h2 className="text-lg font-bold text-ink">Equipamentos de proteção (EPI)</h2>
        <MateriaisParaObra materiais={kit.epi.map(paraBusca)} afiliados={afiliados} calculadora={kit.servico} titulo="EPI" mostrarSemAfiliado notaRodape={NOTA_KIT} />
      </section>

      {/* Anúncio nativo "Patrocinado" (fase 20), posição materiais do kit por serviço (contexto: serviço). */}
      <AnuncioNativo posicao="materiais" servico={kit.servico} />

      <PerguntasFrequentes itens={kit.faq} />

      {/* Anúncio só DEPOIS de todo o conteúdo (grupos + perguntas) e longe dos botões. Desligado por padrão. */}
      <AdSlot posicao="fim" calculadora={kit.servico} />

      <section className="rounded-2xl bg-ink p-6 text-paper">
        <h2 className="font-display text-xl font-black">Calcule a quantidade e peça orçamento</h2>
        <p className="mt-2 text-sm text-paper/80">Os consumos acima são por m² ou por unidade. Na calculadora de {kit.nome.toLowerCase()} você calcula a quantidade para a sua obra e, se quiser, pede orçamento a um pedreiro com esse cálculo.</p>
        <Link href={`/calculadoras/${kit.servico}`} className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">
          Ir para a calculadora de {kit.nome.toLowerCase()}
        </Link>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-bold text-ink">Outros kits</h2>
        <div className="flex flex-wrap gap-2">
          {KITS_LISTA.filter((k) => k.servico !== kit.servico).map((k) => (
            <Link key={k.servico} href={`/materiais/${k.servico}`} className="rounded-full border border-line bg-white px-4 py-2 text-sm hover:border-accent/40">{k.nome}</Link>
          ))}
        </div>
      </section>
    </div>
  );
}
