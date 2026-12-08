import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buscarPerfilPublico, urlPerfil } from "../../../../lib/perfil-publico/dados";
import { textoConsentimentoNominal } from "../../../../lib/public-request";
import { PedirOrcamentoNominal } from "../../../../components/PedirOrcamentoNominal";

// Página transacional: lida em runtime (flag + publicação valem na hora) e fora de índice.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) return { title: { absolute: "Perfil não encontrado | PedreirosBR" }, robots: { index: false, follow: false } };
  const primeiro = p.nome.split(/\s+/)[0];
  return {
    title: { absolute: `Pedir orçamento a ${primeiro} | PedreirosBR` },
    robots: { index: false, follow: false },
    alternates: { canonical: urlPerfil(p.slug) },
  };
}

export default async function OrcamentoNominalPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await buscarPerfilPublico(slug);
  if (!p) notFound();

  const primeiro = p.nome.split(/\s+/)[0];
  const cidadeLabel = p.cidade ? `${p.cidade.nome} (${p.cidade.uf})` : null;

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-6 sm:py-10">
      <div>
        <Link href={`/pedreiro/${p.slug}`} className="text-sm font-semibold text-accent-dark underline">← Voltar ao perfil de {primeiro}</Link>
        <h1 className="mt-3 font-display text-2xl font-black text-ink sm:text-3xl">Pedir orçamento a {p.nome}</h1>
        <p className="mt-2 text-ink-soft">
          Deixe seu WhatsApp e, se quiser, conte o que precisa. Seu pedido vai primeiro para {primeiro}
          {cidadeLabel ? <> em {cidadeLabel}</> : null}. Preço, prazo e execução são combinados direto com o
          profissional. O PedreirosBR não garante nem avalia o trabalho.
        </p>
      </div>
      <PedirOrcamentoNominal slug={p.slug} nome={p.nome} consentText={textoConsentimentoNominal(p.nome)} />
    </div>
  );
}
