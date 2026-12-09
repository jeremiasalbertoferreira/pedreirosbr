import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getOficioAtivo, SITE_URL } from "../../../oficios";
import { UFS, getUF } from "../../../lib/data/ufs";
import { cidadesPorUF } from "../../../lib/data/cidades";
import { SINAPI, SINAPI_FONTE, SINAPI_MEDIA_UFS, SINAPI_NACIONAL, SINAPI_MES_REFERENCIA, getSinapi } from "../../../lib/data/sinapi";
import { JsonLd } from "../../../components/JsonLd";
import { cidadesIndexaveis } from "../../../lib/seo/indexacao";
import { QUANTIDADES } from "../../../lib/quantidades";

const oficio = getOficioAtivo();

// Lê o conjunto de cidades indexáveis (cache curto) em runtime, como a página de cidade. Sempre indexável.
export const dynamic = "force-dynamic";

export function generateStaticParams() {
  return SINAPI.map((s) => ({ uf: s.uf.toLowerCase() }));
}

/** Valor da UF em R$/m² com 2 casas (padrão brasileiro). */
function reaisM2(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Referência de comparação: o agregado NACIONAL oficial (Brasil) quando o extrato o traz; senão, a média
// das 27 UFs, rotulada honestamente como "média dos estados".
const REFERENCIA = SINAPI_NACIONAL ?? SINAPI_MEDIA_UFS;
const REF_NOME = SINAPI_NACIONAL != null ? "média nacional (Brasil)" : "média dos estados";
const REF_NOME_CURTO = SINAPI_NACIONAL != null ? "Média nacional (Brasil)" : "Média dos 27 estados";

function comparacao(valor: number): { texto: string; pct: number } {
  const pct = Math.round(((valor - REFERENCIA) / REFERENCIA) * 1000) / 10;
  if (Math.abs(pct) < 0.5) return { texto: `praticamente igual à ${REF_NOME}`, pct };
  return { texto: pct > 0 ? `${pct.toFixed(1)}% acima da ${REF_NOME}` : `${Math.abs(pct).toFixed(1)}% abaixo da ${REF_NOME}`, pct };
}

export async function generateMetadata({ params }: { params: Promise<{ uf: string }> }): Promise<Metadata> {
  const { uf } = await params;
  const s = getSinapi(uf);
  if (!s) return {};
  return {
    title: { absolute: `Custo da obra em ${s.nome} (${s.uf}): ${reaisM2(s.valor)}/m² — referência SINAPI` },
    description: `Custo médio do m² de construção em ${s.nome}: ${reaisM2(s.valor)}/m² (SINAPI/IBGE, ${SINAPI_MES_REFERENCIA}). Referência de custo de construção, não orçamento. Compare com a ${REF_NOME} e calcule sua obra grátis.`,
    alternates: { canonical: `${SITE_URL}/custo-da-obra/${s.uf.toLowerCase()}` },
  };
}

export default async function CustoDaObraPage({ params }: { params: Promise<{ uf: string }> }) {
  const { uf } = await params;
  const s = getSinapi(uf);
  if (!s) notFound();

  const ufData = getUF(s.uf);
  const comp = comparacao(s.valor);
  const cidadesDaUF = cidadesPorUF(s.uf);

  // Links internos SÓ para cidades indexáveis da UF (nunca para páginas com noindex).
  const indexaveis = await cidadesIndexaveis();
  const porPopulacao = [...cidadesDaUF].sort((a, b) => b.populacao - a.populacao);
  const cidadesLinks = porPopulacao.filter((c) => indexaveis.has(c.slug)).slice(0, 16);
  // Maior cidade da UF: destino do CTA de pedido (onde o cliente calcula e, se quiser, autoriza o contato).
  const maiorCidade = porPopulacao[0];

  // Ranking simples da UF entre as 27 (dado próprio): posição por custo.
  const ranking = [...SINAPI].sort((a, b) => b.valor - a.valor);
  const posicao = ranking.findIndex((x) => x.uf === s.uf) + 1;

  const calculadoras = [...oficio.servicos, ...QUANTIDADES].slice(0, 8);

  return (
    <div className="space-y-8 py-8 sm:py-10">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "Dataset",
            name: `Custo médio do m² de construção em ${s.nome} (${s.uf})`,
            description: `Custo médio do m² de construção (SINAPI/IBGE) em ${s.nome}, mês de referência ${SINAPI_MES_REFERENCIA}. Referência de custo de construção, não cotação de reforma.`,
            url: `${SITE_URL}/custo-da-obra/${s.uf.toLowerCase()}`,
            creator: { "@type": "GovernmentOrganization", name: "IBGE" },
            isBasedOn: SINAPI_FONTE.url,
            variableMeasured: "Custo médio do m² de construção (R$/m²)",
            temporalCoverage: SINAPI_MES_REFERENCIA,
            publisher: { "@id": `${SITE_URL}/#organizacao` },
          },
          {
            "@context": "https://schema.org",
            "@type": "Article",
            headline: `Custo da obra em ${s.nome} (${s.uf}): quanto custa o m² da construção`,
            url: `${SITE_URL}/custo-da-obra/${s.uf.toLowerCase()}`,
            about: `custo de construção em ${s.nome}`,
            publisher: { "@id": `${SITE_URL}/#organizacao` },
          },
        ]}
      />

      <div data-answer-block>
        <h1 className="text-3xl font-extrabold text-neutral-900">
          Quanto custa o m² da construção em {s.nome} ({s.uf})?
        </h1>
        <p className="mt-3 text-lg text-neutral-700">
          O custo médio do m² de construção em <strong>{s.nome}</strong> é de <strong>{reaisM2(s.valor)}/m²</strong>,
          segundo o <strong>SINAPI/IBGE</strong> ({SINAPI_MES_REFERENCIA}). Isso é <strong>{comp.texto}</strong>{" "}
          ({REF_NOME}: {reaisM2(REFERENCIA)}/m²).
        </p>
        <p className="mt-3 rounded-xl border border-orange-200 bg-orange-50 p-4 text-sm leading-relaxed text-neutral-800">
          Importante: este é um valor de <strong>referência de custo de construção</strong> (obra nova),
          divulgado pelo IBGE por unidade da federação — <strong>não é um orçamento</strong> da sua obra nem uma
          cotação de reforma. O preço real depende do projeto, do acabamento e da mão de obra contratada.{" "}
          <a href={SINAPI_FONTE.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-orange-800 underline">
            Fonte: {SINAPI_FONTE.nome}
          </a>.
        </p>
      </div>

      <section className="overflow-hidden rounded-xl border border-orange-200 bg-white">
        <table className="w-full text-left text-sm">
          <tbody>
            <tr className="bg-white">
              <th scope="row" className="px-4 py-3 font-medium text-neutral-800">Custo médio do m² em {s.nome}</th>
              <td className="px-4 py-3 text-neutral-700">{reaisM2(s.valor)}/m²</td>
            </tr>
            <tr className="bg-orange-50">
              <th scope="row" className="px-4 py-3 font-medium text-neutral-800">{REF_NOME_CURTO}</th>
              <td className="px-4 py-3 text-neutral-700">{reaisM2(REFERENCIA)}/m²</td>
            </tr>
            <tr className="bg-white">
              <th scope="row" className="px-4 py-3 font-medium text-neutral-800">Posição de {s.uf} entre as 27 UFs (mais caro → mais barato)</th>
              <td className="px-4 py-3 text-neutral-700">{posicao}ª</td>
            </tr>
            <tr className="bg-orange-50">
              <th scope="row" className="px-4 py-3 font-medium text-neutral-800">Mês de referência</th>
              <td className="px-4 py-3 text-neutral-700">{SINAPI_MES_REFERENCIA}</td>
            </tr>
          </tbody>
        </table>
        <p className="bg-orange-50 px-4 py-3 text-sm text-neutral-700">
          O SINAPI mede o custo de construção de obra nova por m². Reformas, acabamentos e a mão de obra de cada
          serviço variam. Para estimar um serviço específico, use as calculadoras abaixo.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-extrabold text-neutral-900">Calcule sua obra em {s.nome}</h2>
        <p className="mt-1 text-neutral-600">
          As calculadoras usam a referência de {ufData.nome} e saem na hora, com a metodologia explicada. Elas
          estimam o serviço; o SINAPI acima é só o custo de construção de referência da UF.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {calculadoras.map((c) => (
            <Link key={c.slug} href={`/calculadoras/${c.slug}`} className="rounded-full border border-orange-200 bg-white px-4 py-2 text-sm hover:border-orange-400">
              {c.nome}
            </Link>
          ))}
        </div>
      </section>

      {cidadesLinks.length > 0 && (
        <section>
          <h2 className="mb-1 text-2xl font-extrabold text-neutral-900">{oficio.nomePlural} em cidades de {ufData.nome}</h2>
          <p className="mb-3 text-sm text-neutral-600">
            Veja a referência por cidade e, quando houver, os profissionais com perfil publicado.
          </p>
          <div className="flex flex-wrap gap-2">
            {cidadesLinks.map((c) => (
              <Link key={c.slug} href={`/pedreiro-em/${c.slug}`} className="rounded-full border border-orange-200 bg-white px-4 py-2 text-sm hover:border-orange-400">
                {c.nome}
              </Link>
            ))}
          </div>
        </section>
      )}

      {maiorCidade && (
        <section id="pedido" className="rounded-xl bg-white p-6">
          <h2 className="text-lg font-bold text-neutral-900">Precisa de um {oficio.nome.toLowerCase()} em {s.nome}?</h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-700">
            Calcule sua obra e, se quiser, autorize o envio do seu contato a um {oficio.nome.toLowerCase()} ativo na
            sua cidade. Sem custo para você e sem garantia de quantidade de propostas: um profissional por pedido.
          </p>
          <Link href={`/pedreiro-em/${maiorCidade.slug}#calcular`} className="mt-4 inline-block rounded-lg bg-orange-700 px-5 py-3 font-semibold text-white hover:bg-orange-800">
            Calcular e pedir orçamento
          </Link>
        </section>
      )}

      <section>
        <h2 className="mb-3 text-lg font-bold text-neutral-900">Custo da obra em outros estados</h2>
        <div className="flex flex-wrap gap-2">
          {UFS.filter((u) => u.uf !== s.uf).map((u) => (
            <Link key={u.uf} href={`/custo-da-obra/${u.uf.toLowerCase()}`} className="rounded-full border border-orange-200 bg-white px-3 py-1.5 text-sm hover:border-orange-400">
              {u.nome}
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
