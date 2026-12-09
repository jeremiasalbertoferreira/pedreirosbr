import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getOficioAtivo, SITE_URL } from "../../../oficios";
import { getUF } from "../../../lib/data/ufs";
import { CIDADES, getCidade, cidadesPorUF, type CidadeData } from "../../../lib/data/cidades";
import { calcReboco, calcMuro, calcPintura } from "../../../lib/calc/engines";
import { brlFmt } from "../../../lib/format";
import { JsonLd } from "../../../components/JsonLd";
import { CalculadoraCidade } from "../../../components/CalculadoraCidade";
import { lerConfigMonetizacao } from "../../../lib/monetizacao/config";
import { CadastroProfissional } from "../../../components/CadastroProfissional";
import { propostaFormulario, fraseCobrancaCurta } from "../../../lib/proposta";
import { deveIndexarCidade } from "../../../lib/seo/indexacao";
import { listarPerfisPublicadosDaCidade, contarPerfisPublicadosDaCidade } from "../../../lib/perfil-publico/dados";

const oficio = getOficioAtivo();

// O bloco "É pedreiro em <cidade>?" mostra o estado da cobrança (grátis/preços ou "em implantação").
// force-dynamic faz a página renderizar a cada requisição, lendo o ambiente vivo — prevalece sobre o
// generateStaticParams abaixo (que deixa de pré-renderizar no build), para valer sem rebuild quando a
// cobrança é ligada só em runtime (fase 3b).
export const dynamic = "force-dynamic";

export function generateStaticParams() {
  return CIDADES.map((c) => ({ cidade: c.slug }));
}

/** Referências estaduais usadas no título, na descrição e na página, sempre os mesmos números. */
function referencias(c: CidadeData) {
  const uf = getUF(c.uf);
  return {
    uf,
    // Preços de referência calculados pelo próprio motor (consistência total)
    reboco: calcReboco(40, 1, uf),
    muro: calcMuro(15, 2, 1, uf),
    pintura: calcPintura(60, 2, 1, uf),
    diariaMin: Math.round(180 * uf.multiplicadorMaoDeObra),
    diariaMax: Math.round(280 * uf.multiplicadorMaoDeObra),
  };
}

export async function generateMetadata({ params }: { params: Promise<{ cidade: string }> }): Promise<Metadata> {
  const { cidade } = await params;
  const c = getCidade(cidade);
  if (!c) return {};
  const r = referencias(c);
  const meta: Metadata = {
    // Quem busca "pedreiro em <cidade>" ou "valor da diária" quer um número: ele vai no título,
    // já marcado como estimado. `absolute` dispensa o sufixo do site para o valor caber no resultado.
    title: { absolute: `Pedreiro em ${c.nome} (${c.uf}): diária estimada de R$ ${r.diariaMin} a R$ ${r.diariaMax}` },
    description: `Valor da diária de pedreiro em ${c.nome}: estimativa de R$ ${r.diariaMin} a R$ ${r.diariaMax}, referência de ${c.uf}. Reboco ≈ ${brlFmt(r.reboco.maoDeObraM2)}/m², muro ≈ ${brlFmt(r.muro.maoDeObraM2)}/m². Calcule sua obra grátis.`,
    alternates: { canonical: `${SITE_URL}/pedreiro-em/${c.slug}` },
  };
  // Indexação decidida por indexavel(célula) em runtime (fase 13): célula não indexável recebe noindex,
  // follow — a página segue 200, com canonical, e os links continuam rastreados.
  if (!(await deveIndexarCidade(c.slug))) meta.robots = { index: false, follow: true };
  return meta;
}

export default async function CidadePage({ params }: { params: Promise<{ cidade: string }> }) {
  const { cidade } = await params;
  const c = getCidade(cidade);
  if (!c) notFound();

  const { uf, reboco, muro, pintura, diariaMin, diariaMax } = referencias(c);
  const cidadesDaUF = cidadesPorUF(c.uf);
  // Bloco "Pedreiros em [cidade]" (fase 8): só perfis PUBLICADOS. Vazio → a página mostra só o CTA normal.
  const [perfisCidade, totalPerfisCidade] = await Promise.all([
    listarPerfisPublicadosDaCidade(c.slug),
    contarPerfisPublicadosDaCidade(c.slug),
  ]);
  const { afiliados } = lerConfigMonetizacao();
  const vizinhas = cidadesDaUF.filter((x) => x.slug !== c.slug).slice(0, 8);
  // Dado próprio da cidade (população IBGE da base): posição no estado e as cidades de porte mais próximo.
  const porPopulacao = [...cidadesDaUF].sort((a, b) => b.populacao - a.populacao);
  const posicao = porPopulacao.findIndex((x) => x.slug === c.slug);
  const proximasEmPorte = porPopulacao.slice(Math.max(0, posicao - 2), posicao + 3).filter((x) => x.slug !== c.slug);

  const tabela = [
    { servico: "Diária de pedreiro", preco: `R$ ${diariaMin} a R$ ${diariaMax}/dia`, slug: null },
    { servico: "Reboco de parede", preco: `${brlFmt(reboco.maoDeObraM2)}/m² (mão de obra)`, slug: "reboco" },
    { servico: "Construção de muro", preco: `${brlFmt(muro.maoDeObraM2)}/m² (mão de obra)`, slug: "muro" },
    { servico: "Pintura (2 demãos)", preco: `${brlFmt(pintura.maoDeObraM2)}/m² (mão de obra)`, slug: "pintura" },
  ];

  return (
    <div className="space-y-8 py-8 sm:py-10">
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "WebPage",
            name: `Pedreiro em ${c.nome} (${c.uf}): diária estimada e preço por m²`,
            url: `${SITE_URL}/pedreiro-em/${c.slug}`,
            description: `Estimativas preliminares com fatores de ${uf.nome}, não cotações de ${c.nome}.`,
            publisher: { "@id": `${SITE_URL}/#organizacao` },
          },
        ]}
      />

      {/* Bloco de resposta extraível — responde a pergunta em 2 frases */}
      <div data-answer-block>
        <h1 className="text-3xl font-extrabold text-neutral-900">
          Quanto custa um {oficio.nome.toLowerCase()} em {c.nome} ({c.uf})?
        </h1>
        <p className="mt-3 text-lg text-neutral-700">
          Para planejar uma obra em <strong>{c.nome}</strong>, a simulação usa a referência estadual
          de <strong>{uf.nome}</strong>: diária estimada entre <strong>R$ {diariaMin} e R$ {diariaMax}</strong>.
          Por serviço: reboco ≈{" "}
          <strong>{brlFmt(reboco.maoDeObraM2)}/m²</strong>, muro ≈ <strong>{brlFmt(muro.maoDeObraM2)}/m²</strong> e
          pintura ≈ <strong>{brlFmt(pintura.maoDeObraM2)}/m²</strong> de mão de obra.
        </p>
        <a href="#calcular" className="mt-4 inline-block rounded-lg bg-orange-700 px-5 py-3 font-semibold text-white hover:bg-orange-800">
          Calcular minha obra em {c.nome}
        </a>
        <p className="mt-3 rounded-xl border border-orange-200 bg-orange-50 p-4 text-sm leading-relaxed text-neutral-800">
          Não é uma pesquisa de preços de {c.nome}. Todas as cidades de {uf.nome} usam os mesmos fatores internos.
          O preço contratado pode ser diferente. <Link href="/metodologia" className="font-semibold text-orange-800 underline">Veja a metodologia e as limitações</Link>.
        </p>
      </div>

      <section className="overflow-hidden rounded-xl border border-orange-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-orange-700 text-white">
            <tr>
              <th scope="col" className="px-4 py-3">Serviço</th>
              <th scope="col" className="px-4 py-3">Estimativa estadual ({c.uf})</th>
            </tr>
          </thead>
          <tbody>
            {tabela.map((t, i) => (
              <tr key={i} className={i % 2 ? "bg-orange-50" : "bg-white"}>
                <td className="px-4 py-3 font-medium text-neutral-800">
                  {t.slug ? <Link href={`/calculadoras/${t.slug}`} className="text-orange-700 underline">{t.servico}</Link> : t.servico}
                </td>
                <td className="px-4 py-3 text-neutral-700">{t.preco}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="bg-orange-50 px-4 py-3 text-sm text-neutral-700">
          Valores calculados com bases internas de mão de obra e multiplicador estadual de {uf.multiplicadorMaoDeObra.toLocaleString("pt-BR")}.
          Sem cotação em tempo real ou competência de pesquisa municipal. Materiais não estão incluídos nesta tabela.
        </p>
      </section>

      <section id="calcular" className="scroll-mt-24">
        <h2 className="text-2xl font-extrabold text-neutral-900">Calcule sua obra em {c.nome}</h2>
        <p className="mt-1 text-neutral-600">
          Escolha o serviço e informe as medidas. O resultado sai na hora, com a referência de {uf.nome}. Se quiser, receba uma cópia
          no WhatsApp e autorize o contato do {oficio.nome.toLowerCase()} ativo em {c.nome} no PedreirosBR. Se ainda não houver um, você é avisado na hora e o pedido fica disponível por 7 dias.
        </p>
        <div className="mt-5">
          <CalculadoraCidade servicos={oficio.servicos} uf={uf} cidadesDaUF={cidadesDaUF} cidade={c.slug} afiliados={afiliados} />
        </div>
      </section>

      {perfisCidade.length > 0 && (
        <section aria-labelledby="perfis-cidade-titulo" className="scroll-mt-24">
          <h2 id="perfis-cidade-titulo" className="text-2xl font-extrabold text-neutral-900">Pedreiros em {c.nome}</h2>
          <p className="mt-1 text-neutral-600">
            {totalPerfisCidade === 1
              ? "1 pedreiro com perfil publicado nesta cidade."
              : `${totalPerfisCidade} pedreiros com perfil publicado nesta cidade${totalPerfisCidade > perfisCidade.length ? ` (mostrando ${perfisCidade.length})` : ""}.`}
            {" "}Mostramos primeiro quem indicou disponibilidade; depois, por atividade mais recente.
          </p>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {perfisCidade.map((perfil) => (
              <li key={perfil.slug} className="rounded-xl border border-orange-200 bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <Link href={`/pedreiro/${perfil.slug}`} className="font-display text-lg font-bold text-orange-800 underline">
                    {perfil.nome}
                  </Link>
                  {perfil.disponivel && (
                    <span className="shrink-0 rounded-full bg-green-100 px-2.5 py-1 text-xs font-semibold text-green-800">Disponibilidade informada</span>
                  )}
                </div>
                {(perfil.oficios.length > 0 || perfil.servicos.length > 0) && (
                  <p className="mt-1 text-sm text-neutral-600">{[...perfil.oficios, ...perfil.servicos].slice(0, 4).join(" · ")}</p>
                )}
                <Link href={`/pedreiro/${perfil.slug}/orcamento`} className="mt-3 inline-block rounded-lg bg-orange-700 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-800">
                  Pedir orçamento
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-neutral-500">
            Perfis publicados pelos próprios profissionais. Preço, prazo e execução são combinados com cada um; o PedreirosBR não verifica experiência nem avalia o trabalho.
          </p>
        </section>
      )}

      <section id="para-profissionais" className="scroll-mt-24">
        <h2 className="text-2xl font-extrabold text-neutral-900">É {oficio.nome.toLowerCase()} em {c.nome}?</h2>
        <p className="mt-1 text-neutral-600">
          Crie seu perfil aqui mesmo, de graça, e escolha receber os contatos de clientes de {c.nome} pelo WhatsApp.
          {" "}{fraseCobrancaCurta()} Antes de qualquer cobrança você recebe o preço e só paga se aceitar.
          {" "}Sem garantia de quantidade de pedidos. <Link href="/para-pedreiros" className="font-semibold text-orange-800 underline">Como funciona</Link>.
        </p>
        <div className="mt-5">
          <CadastroProfissional ufs={[uf]} cidades={cidadesDaUF} ufInicial={uf.uf} cidadeInicial={c.slug} proposta={propostaFormulario()} />
        </div>
      </section>

      <section className="rounded-xl bg-white p-6">
        <h2 className="text-lg font-bold text-neutral-900">{c.nome} em números</h2>
        <p className="mt-2 text-sm leading-relaxed text-neutral-700">
          {c.nome} tem cerca de {c.populacao.toLocaleString("pt-BR")} habitantes (estimativa do IBGE para 2024, código IBGE {c.ibge}).
          Entre as {porPopulacao.length} cidades de {uf.nome} com 40 mil habitantes ou mais que o PedreirosBR lista, é a {posicao + 1}ª em população.
          {proximasEmPorte.length > 0 && " Cidades do estado de porte mais próximo:"}
        </p>
        {proximasEmPorte.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2 text-sm">
            {proximasEmPorte.map((v) => (
              <li key={v.slug}>
                <Link href={`/pedreiro-em/${v.slug}`} className="rounded-full border border-orange-200 bg-paper px-3 py-1.5 hover:border-orange-400">
                  {v.nome} ({v.populacao.toLocaleString("pt-BR")} hab.)
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-sm text-neutral-600">
          Para medir a obra, use as calculadoras de <Link href="/calculadoras/metros-quadrados" className="underline">metros quadrados</Link>,{" "}
          <Link href="/calculadoras/tijolos-e-blocos" className="underline">tijolos e blocos</Link> e{" "}
          <Link href="/calculadoras/concreto" className="underline">concreto</Link>: elas não dependem de preço, só das medidas.
        </p>
      </section>

      {vizinhas.length > 0 && (
        <section>
          <h2 className="mb-3 text-lg font-bold text-neutral-900">{oficio.nome} em outras cidades de {uf.nome}</h2>
          <div className="flex flex-wrap gap-2">
            {vizinhas.map((v) => (
              <Link key={v.slug} href={`/pedreiro-em/${v.slug}`} className="rounded-full border border-orange-200 bg-white px-4 py-2 text-sm hover:border-orange-400">
                {v.nome}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
