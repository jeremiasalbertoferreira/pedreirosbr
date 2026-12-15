import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SITE_URL } from "../../../oficios";
import { JsonLd } from "../../../components/JsonLd";
import { CompartilharPerfil } from "../../../components/CompartilharPerfil";
import { buscarPerfilPublico, urlPerfil, type PerfilPublico } from "../../../lib/perfil-publico/dados";

// Sempre renderizado no pedido: a flag PERFIL_PUBLICO_ENABLED é lida em runtime e despublicar vale na hora.
export const dynamic = "force-dynamic";

function titulo(p: PerfilPublico): string {
  return p.cidade ? `${p.nome} — Pedreiro em ${p.cidade.nome} (${p.cidade.uf})` : `${p.nome} — Pedreiro`;
}

function descricao(p: PerfilPublico): string {
  if (p.bio) return p.bio.length > 155 ? `${p.bio.slice(0, 152).trim()}…` : p.bio;
  const onde = p.cidade ? ` em ${p.cidade.nome} (${p.cidade.uf})` : "";
  const servicos = p.servicos.length ? ` Serviços: ${p.servicos.slice(0, 3).join(", ")}.` : "";
  return `Perfil de ${p.nome}, pedreiro${onde}, no PedreirosBR.${servicos}`;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) return { title: { absolute: "Perfil não encontrado | PedreirosBR" }, robots: { index: false, follow: false } };
  const url = urlPerfil(p.slug);
  return {
    title: { absolute: `${titulo(p)} | PedreirosBR` },
    description: descricao(p),
    alternates: { canonical: url },
    // Só indexa um perfil com bio e, com o portfólio ligado, ao menos 1 foto aprovada (coerente com o sitemap).
    robots: p.indexavel ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: {
      title: titulo(p), description: descricao(p), url, type: "profile", siteName: "PedreirosBR", locale: "pt_BR",
      ...(p.fotos.length ? { images: [{ url: `${url}/foto/${p.fotos[0].codigo}` }] } : {}),
    },
    twitter: { card: p.fotos.length ? "summary_large_image" : "summary", title: titulo(p), description: descricao(p) },
  };
}

function iniciais(nome: string): string {
  const partes = nome.split(/\s+/).filter(Boolean);
  const a = partes[0]?.[0] ?? "P";
  const b = partes.length > 1 ? partes[partes.length - 1][0] : "";
  return (a + b).toUpperCase();
}

export default async function PerfilPedreiroPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) notFound();

  const url = urlPerfil(p.slug);
  const primeiroNome = p.nome.split(/\s+/)[0];
  const cidadeLabel = p.cidade ? `${p.cidade.nome} (${p.cidade.uf})` : null;
  const contato = p.whatsappUrl
    ? `${p.whatsappUrl}?text=${encodeURIComponent(`Olá, ${primeiroNome}! Vi seu perfil no PedreirosBR e gostaria de um orçamento.`)}`
    : null;

  const pessoa: Record<string, unknown> = {
    "@type": "Person",
    "@id": `${url}#pessoa`,
    name: p.nome,
    jobTitle: "Pedreiro",
    url,
    ...(p.bio ? { description: p.bio } : {}),
    ...(p.servicos.length ? { knowsAbout: p.servicos } : {}),
    ...(p.fotos.length ? { image: p.fotos.map((f) => `${url}/foto/${f.codigo}`) } : {}),
    ...(p.cidade ? { address: { "@type": "PostalAddress", addressLocality: p.cidade.nome, addressRegion: p.cidade.uf, addressCountry: "BR" } } : {}),
  };
  const disponibilidadeTexto = p.disponibilidade
    ? [
        p.disponibilidade.aPartirDe ? `Disponível a partir de ${p.disponibilidade.aPartirDe}` : null,
        p.disponibilidade.dias.length ? `Atende: ${p.disponibilidade.dias.join(", ")}` : null,
      ].filter(Boolean).join(". ")
    : null;
  // Negócio local (fase 8): descreve o profissional como prestador de serviço na cidade, só com o que ele
  // publicou. Sem nota, sem "verificado"/"garantido": preço, prazo e execução são combinados com ele.
  const negocio: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "HomeAndConstructionBusiness",
    "@id": `${url}#negocio`,
    name: p.nome,
    url,
    ...(p.bio ? { description: p.bio } : {}),
    ...(p.servicos.length || p.oficios.length ? { knowsAbout: [...p.oficios, ...p.servicos] } : {}),
    ...(p.fotos.length ? { image: p.fotos.map((f) => `${url}/foto/${f.codigo}`) } : {}),
    ...(p.cidade
      ? {
          areaServed: { "@type": "City", name: p.cidade.nome },
          address: { "@type": "PostalAddress", addressLocality: p.cidade.nome, addressRegion: p.cidade.uf, addressCountry: "BR" },
        }
      : {}),
  };
  const jsonLd: Record<string, unknown>[] = [
    {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      url,
      name: titulo(p),
      ...(p.publicadoEm ? { dateCreated: p.publicadoEm.toISOString() } : {}),
      dateModified: p.atualizadoEm.toISOString(),
      mainEntity: pessoa,
      publisher: { "@id": `${SITE_URL}/#organizacao` },
    },
    negocio,
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "PedreirosBR", item: SITE_URL },
        ...(p.cidade ? [{ "@type": "ListItem", position: 2, name: `Pedreiro em ${p.cidade.nome}`, item: `${SITE_URL}/pedreiro-em/${p.cidade.slug}` }] : []),
        { "@type": "ListItem", position: p.cidade ? 3 : 2, name: p.nome, item: url },
      ],
    },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-6 py-6 sm:py-10">
      <JsonLd data={jsonLd} />

      {/* Cabeçalho de identidade */}
      <header className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <div className="flex items-center gap-4">
          <div
            aria-hidden
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-accent-soft font-display text-2xl font-black text-accent-dark sm:h-20 sm:w-20 sm:text-3xl"
          >
            {iniciais(p.nome)}
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-black leading-tight text-ink sm:text-3xl">{p.nome}</h1>
            <p className="mt-1 text-ink-soft">
              Pedreiro{cidadeLabel ? <> em <Link href={`/pedreiro-em/${p.cidade!.slug}`} className="font-semibold text-accent-dark underline">{cidadeLabel}</Link></> : null}
            </p>
            {p.oficios.length > 0 && (
              <p className="mt-1 text-sm text-ink-soft">{p.oficios.join(" · ")}</p>
            )}
            {p.seloConferidoEm && (
              <p className="mt-2">
                <span
                  title="Conferimos nome e CPF/CNPJ. Não é garantia de qualidade do serviço."
                  className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success-dark"
                >
                  ✓ Identidade conferida pelo PedreirosBR em {p.seloConferidoEm.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "America/Sao_Paulo" })}
                </span>
              </p>
            )}
          </div>
        </div>
        {p.seloConferidoEm && (
          <p className="mt-3 text-xs text-ink-soft">Conferimos o nome e o CPF/CNPJ deste profissional. Não é garantia de qualidade do serviço nem recomendação.</p>
        )}

        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          {/* CTA principal: "Pedir orçamento" (nunca "Contratar"). Leva ao pedido nominal. */}
          <Link
            href={`/pedreiro/${p.slug}/orcamento`}
            className="inline-flex min-h-12 items-center justify-center rounded-xl bg-accent px-5 py-3 font-display text-lg font-bold text-white hover:bg-accent-dark"
          >
            Pedir orçamento
          </Link>
          {contato && (
            <a
              href={contato}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-12 items-center justify-center rounded-xl bg-success px-5 py-3 font-display text-lg font-bold text-white hover:bg-success-dark"
            >
              Chamar {primeiroNome} no WhatsApp
            </a>
          )}
        </div>
      </header>

      {p.bio && (
        <section aria-labelledby="sobre-titulo" className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 id="sobre-titulo" className="font-display text-xl font-black text-ink">Sobre</h2>
          <p className="mt-3 whitespace-pre-line leading-relaxed text-ink-soft">{p.bio}</p>
        </section>
      )}

      {p.fotos.length > 0 && (
        <section aria-labelledby="fotos-titulo" className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 id="fotos-titulo" className="font-display text-xl font-black text-ink">Fotos de obras</h2>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {p.fotos.map((f, i) => (
              <li key={f.codigo} className="overflow-hidden rounded-xl border border-ink/10 bg-paper-deep">
                {/* eslint-disable-next-line @next/next/no-img-element -- imagem servida por rota própria com cache; sem otimizador */}
                <img
                  src={`${url}/foto/${f.codigo}`}
                  alt={`Foto de obra de ${primeiroNome}${cidadeLabel ? ` em ${cidadeLabel}` : ""}`}
                  width={f.largura}
                  height={f.altura}
                  loading={i === 0 ? "eager" : "lazy"}
                  className="h-44 w-full object-cover sm:h-48"
                />
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-ink-soft">Fotos publicadas pelo profissional e conferidas pelo PedreirosBR. Podem não representar obras recentes.</p>
        </section>
      )}

      {disponibilidadeTexto && p.disponibilidade && (
        <section aria-labelledby="disp-titulo" className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 id="disp-titulo" className="font-display text-xl font-black text-ink">Disponibilidade</h2>
          {p.disponibilidade.aPartirDe && (
            <p className="mt-2 text-ink-soft">Disponível a partir de <strong className="text-ink">{p.disponibilidade.aPartirDe}</strong>.</p>
          )}
          {p.disponibilidade.dias.length > 0 && (
            <p className="mt-1 text-ink-soft">Dias de atendimento: <strong className="text-ink">{p.disponibilidade.dias.join(", ")}</strong>.</p>
          )}
          <p className="mt-2 text-xs text-ink-soft">
            Informado pelo profissional, atualizado em {p.disponibilidade.atualizadoEm.toLocaleDateString("pt-BR")}. Confirme com ele antes de combinar a obra.
          </p>
        </section>
      )}

      {p.servicos.length > 0 && (
        <section aria-labelledby="servicos-titulo" className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 id="servicos-titulo" className="font-display text-xl font-black text-ink">Serviços</h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {p.servicos.map((s) => (
              <li key={s} className="rounded-full border border-line bg-accent-soft px-3 py-1.5 text-sm font-medium text-ink">{s}</li>
            ))}
          </ul>
        </section>
      )}

      {p.cidade && (
        <section aria-labelledby="onde-titulo" className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 id="onde-titulo" className="font-display text-xl font-black text-ink">Onde atende</h2>
          <p className="mt-2 text-ink-soft">
            {cidadeLabel}. Veja as <Link href={`/pedreiro-em/${p.cidade.slug}`} className="font-semibold text-accent-dark underline">estimativas de preço de pedreiro em {p.cidade.nome}</Link> e as calculadoras de obra.
          </p>
        </section>
      )}

      <section aria-labelledby="compartilhar-titulo" className="rounded-2xl bg-paper-deep p-5 sm:p-8">
        <h2 id="compartilhar-titulo" className="font-display text-lg font-black text-ink">Compartilhar este perfil</h2>
        <p className="mt-1 break-all text-sm text-ink-soft">{url}</p>
        <div className="mt-3">
          <CompartilharPerfil url={url} titulo={`${p.nome}, pedreiro${cidadeLabel ? ` em ${cidadeLabel}` : ""}`} />
        </div>
      </section>

      <section className="rounded-2xl bg-ink p-5 text-paper sm:p-8">
        <h2 className="font-display text-xl font-black">É pedreiro? Tenha seu perfil público grátis</h2>
        <p className="mt-2 text-sm text-paper/80">
          Crie seu perfil grátis e publique uma página para mandar aos seus clientes, com sua apresentação e seus serviços.
        </p>
        <Link href="/para-pedreiros" className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">
          Quero meu perfil
        </Link>
      </section>

      <p className="text-xs text-ink-soft">
        Perfil publicado pelo próprio profissional, que escolheu as informações exibidas. O PedreirosBR não verifica experiência nem avalia o trabalho.
        Para pedir a remoção, veja a <Link href="/exclusao-de-dados" className="underline">exclusão de dados</Link>.
      </p>
    </div>
  );
}
