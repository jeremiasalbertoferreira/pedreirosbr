import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buscarPerfilPublico, urlPerfil } from "../../../lib/perfil-publico/dados";
import { textoConsentimentoProprio } from "../../../lib/public-request";
import { PedirOrcamentoNominal } from "../../../components/PedirOrcamentoNominal";

// Link pessoal do pedreiro (fase 10). Página transacional: lida em runtime (flag + publicação valem na
// hora), fora de índice. Só existe para perfil PUBLICADO; caso contrário, 404.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) return { title: { absolute: "Perfil não encontrado | PedreirosBR" }, robots: { index: false, follow: false } };
  const primeiro = p.nome.split(/\s+/)[0];
  return {
    title: { absolute: `Peça orçamento a ${primeiro} | PedreirosBR` },
    robots: { index: false, follow: false },
    alternates: { canonical: urlPerfil(p.slug) },
  };
}

export default async function LinkPessoalPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) notFound();

  const primeiro = p.nome.split(/\s+/)[0];
  const cidadeLabel = p.cidade ? `${p.cidade.nome} (${p.cidade.uf})` : null;

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-6 sm:py-10">
      <div>
        <h1 className="font-display text-2xl font-black text-ink sm:text-3xl">Peça orçamento a {p.nome}</h1>
        <p className="mt-2 text-ink-soft">
          Deixe seu WhatsApp e, se quiser, conte o que precisa. Seu pedido vai direto para {primeiro}
          {cidadeLabel ? <> em {cidadeLabel}</> : null}. Preço, prazo e execução são combinados direto com o
          profissional. O PedreirosBR não garante nem avalia o trabalho.
        </p>
        <p className="mt-2 text-sm text-ink-soft">
          Veja o perfil de {primeiro}:{" "}
          <a className="underline" href={urlPerfil(p.slug)}>{urlPerfil(p.slug)}</a>
        </p>
      </div>
      <PedirOrcamentoNominal slug={p.slug} nome={p.nome} consentText={textoConsentimentoProprio(p.nome)} endpoint="/api/lead/proprio" />
    </div>
  );
}
