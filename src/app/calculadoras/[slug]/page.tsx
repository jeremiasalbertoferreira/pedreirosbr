import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getOficioAtivo, SITE_URL } from "../../../oficios";
import { UFS } from "../../../lib/data/ufs";
import { CIDADES } from "../../../lib/data/cidades";
import { Calculadora } from "../../../components/Calculadora";
import { JsonLd } from "../../../components/JsonLd";
import { AdSlot } from "../../../components/AdSlot";
import { CalculadoraQuantidade } from "../../../components/CalculadoraQuantidade";
import AnuncioNativo from "../../../components/AnuncioNativo";
import { DicasDeUso, PerguntasFrequentes } from "../../../components/BlocosDeConteudo";
import { QUANTIDADES, getQuantidade, padroes, type CalcQuantidade } from "../../../lib/quantidades";
import { CONTEUDO_QUANTIDADE } from "../../../lib/quantidades/conteudo";
import { CONTEUDO_SERVICO } from "../../../lib/conteudo/servicos";
import { faqJsonLd, howToJsonLd } from "../../../lib/conteudo/schema";
import { lerConfigMonetizacao } from "../../../lib/monetizacao/config";

const oficio = getOficioAtivo();

export function generateStaticParams() {
  return [...oficio.servicos, ...QUANTIDADES].map((s) => ({ slug: s.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const q = getQuantidade(slug);
  if (q) return { title: q.titulo, description: q.descricao, alternates: { canonical: `${SITE_URL}/calculadoras/${q.slug}` } };
  const s = oficio.servicos.find((x) => x.slug === slug);
  if (!s) return {};
  return {
    title: `Calculadora de ${s.nome.toLowerCase()} — materiais e mão de obra (2026)`,
    description: `${s.perguntaCliente} Simule grátis materiais e mão de obra com fatores internos por estado. Consulte as premissas; não é cotação local.`,
    alternates: { canonical: `${SITE_URL}/calculadoras/${s.slug}` },
  };
}

export default async function CalculadoraPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const quantidade = getQuantidade(slug);
  if (quantidade) return <PaginaQuantidade calc={quantidade} />;
  const servico = oficio.servicos.find((x) => x.slug === slug);
  if (!servico) notFound();

  const url = `${SITE_URL}/calculadoras/${servico.slug}`;
  const conteudo = CONTEUDO_SERVICO[servico.slug];
  const { afiliados } = lerConfigMonetizacao();

  return (
    <div className="space-y-8 py-8 sm:py-10">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "WebApplication",
            name: `Calculadora de ${servico.nome}`,
            url,
            applicationCategory: "UtilitiesApplication",
            operatingSystem: "Web",
            offers: { "@type": "Offer", price: "0", priceCurrency: "BRL" },
          },
          // As perguntas e os passos abaixo estão visíveis na página, com o mesmo texto.
          ...(conteudo ? [faqJsonLd(url, conteudo.faq), howToJsonLd(url, `Como calcular ${servico.nome.toLowerCase()}`, conteudo.comoCalcular)] : []),
        ]}
      />

      {/* Bloco de resposta extraível */}
      <div data-answer-block>
        <h1 className="text-3xl font-extrabold text-ink">{servico.perguntaCliente}</h1>
        <p className="mt-2 text-ink-soft">
          Simule materiais e mão de obra de {servico.nome.toLowerCase()} com fatores internos por estado, sem cotação local.
          Consulte grátis na página ou confirme seu número para receber o resultado no WhatsApp.
        </p>
        <Link href="/metodologia" className="mt-3 inline-block font-semibold text-accent-dark underline">Como calculamos e quais são os limites</Link>
      </div>

      {/* Anúncio nativo "Patrocinado" (fase 20), posição servico: "Oferecido por" para patrocínio de
          categoria (1 por serviço) e CPC quando não houver patrocinador. Só aparece se houver peça. */}
      <AnuncioNativo posicao="servico" servico={servico.slug} />

      <Calculadora servico={servico} ufs={UFS} cidades={CIDADES} afiliados={afiliados} />

      {conteudo && (
        <section className="rounded-xl bg-white p-6">
          <h2 className="text-lg font-bold text-ink">Como calcular {servico.nome.toLowerCase()}</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-ink-soft">
            {conteudo.comoCalcular.map((passo) => <li key={passo}>{passo}</li>)}
          </ol>
        </section>
      )}

      <section className="rounded-xl bg-white p-6">
        <h2 className="text-lg font-bold text-ink">Preço de referência no seu estado</h2>
        <p className="mt-2 text-sm text-ink-soft">
          Os valores são calculados com fatores internos por estado e coeficientes preliminares de consumo.
          Não há consulta em tempo real a fornecedores nem levantamento comprovado de preços por cidade.
          Use a simulação para planejamento inicial e confirme preços, quantidades e condições da obra antes de contratar.
        </p>
      </section>

      {/* Anúncio só depois do texto, longe do formulário e do resultado. Desligado por padrão. */}
      <AdSlot posicao="meio" calculadora={servico.slug} />

      {conteudo && <PerguntasFrequentes itens={conteudo.faq} />}
      {conteudo && <DicasDeUso dicas={conteudo.dicas} />}

      <AdSlot posicao="fim" calculadora={servico.slug} />

      <OutrasCalculadoras atual={servico.slug} />
    </div>
  );
}

function OutrasCalculadoras({ atual }: { atual: string }) {
  const chip = "rounded-full border border-line bg-white px-4 py-2 text-sm hover:border-accent/40";
  return (
    <section>
      <h2 className="mb-3 text-lg font-bold text-ink">Outras calculadoras</h2>
      <div className="flex flex-wrap gap-2">
        {[...QUANTIDADES, ...oficio.servicos].filter((x) => x.slug !== atual).map((x) => (
          <Link key={x.slug} href={`/calculadoras/${x.slug}`} className={chip}>{x.nome}</Link>
        ))}
      </div>
    </section>
  );
}

/** Página de calculadora de quantidade: conta geométrica, com exemplo e fórmula visíveis para quem lê e para a busca. */
function PaginaQuantidade({ calc }: { calc: CalcQuantidade }) {
  const exemplo = calc.calcular(padroes(calc));
  const url = `${SITE_URL}/calculadoras/${calc.slug}`;
  const conteudo = CONTEUDO_QUANTIDADE[calc.slug];
  const { afiliados } = lerConfigMonetizacao();
  return (
    <div className="space-y-8 py-8 sm:py-10">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "WebApplication",
            name: calc.titulo,
            url,
            description: calc.descricao,
            applicationCategory: "UtilitiesApplication",
            operatingSystem: "Web",
            inLanguage: "pt-BR",
            offers: { "@type": "Offer", price: "0", priceCurrency: "BRL" },
          },
          // Perguntas e passos visíveis na página, com o mesmo texto.
          howToJsonLd(url, calc.pergunta.replace(/\?$/, ""), calc.comoCalculamos),
          ...(conteudo ? [faqJsonLd(url, conteudo.faq)] : []),
        ]}
      />

      <div data-answer-block>
        <h1 className="text-3xl font-extrabold text-ink">{calc.pergunta}</h1>
        <p className="mt-2 text-ink-soft">{calc.intro}</p>
      </div>

      {/* Posição servico também na calculadora de quantidade (o slug é um serviço válido de compra). */}
      <AnuncioNativo posicao="servico" servico={calc.slug} />

      <CalculadoraQuantidade slug={calc.slug} siteUrl={SITE_URL} afiliados={afiliados} ufs={UFS} cidades={CIDADES} />

      <section className="rounded-xl bg-white p-6">
        <h2 className="text-lg font-bold text-ink">Como a conta é feita</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-ink-soft">
          {calc.comoCalculamos.map((passo) => <li key={passo}>{passo}</li>)}
        </ol>
      </section>

      <section className="rounded-xl bg-white p-6">
        <h2 className="text-lg font-bold text-ink">Exemplo com os valores iniciais</h2>
        <p className="mt-2 text-sm text-ink-soft">
          Com os números que já vêm preenchidos no formulário, o resultado é <strong className="text-ink">{exemplo.principal.valor}</strong> ({exemplo.principal.rotulo.toLowerCase()}).
        </p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink-soft">
          {exemplo.linhas.map((l) => <li key={l.rotulo}>{l.rotulo}: {l.valor}</li>)}
        </ul>
      </section>

      {/* Anúncio só depois do texto, longe do formulário e do resultado. Desligado por padrão. */}
      <AdSlot posicao="meio" calculadora={calc.slug} />

      <section className="rounded-xl bg-white p-6">
        <h2 className="text-lg font-bold text-ink">O que esta conta não considera</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-ink-soft">
          {calc.limites.map((limite) => <li key={limite}>{limite}</li>)}
        </ul>
      </section>

      {conteudo && <PerguntasFrequentes itens={conteudo.faq} />}
      {conteudo && <DicasDeUso dicas={conteudo.dicas} />}

      <AdSlot posicao="fim" calculadora={calc.slug} />

      <OutrasCalculadoras atual={calc.slug} />
    </div>
  );
}
