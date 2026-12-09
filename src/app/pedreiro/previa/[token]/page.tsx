import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { resolverPrevia } from "../../../../lib/perfil-publico/previa";
import { buscarPerfilPrevia } from "../../../../lib/perfil-publico/dados";

// Prévia privada: lida em runtime, nunca indexada, nunca em sitemap.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "Prévia do seu perfil | PedreirosBR" },
  robots: { index: false, follow: false },
};

function iniciais(nome: string): string {
  const partes = nome.split(/\s+/).filter(Boolean);
  const a = partes[0]?.[0] ?? "P";
  const b = partes.length > 1 ? partes[partes.length - 1][0] : "";
  return (a + b).toUpperCase();
}

export default async function PreviaPerfilPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const professionalId = await resolverPrevia(token);
  if (!professionalId) notFound();
  const resultado = await buscarPerfilPrevia(professionalId);
  if (!resultado) notFound();
  const { perfil: p, publicado } = resultado;
  const primeiroNome = p.nome.split(/\s+/)[0];
  const cidadeLabel = p.cidade ? `${p.cidade.nome} (${p.cidade.uf})` : null;
  const fotoSrc = (codigo: string) => `/pedreiro/previa/${token}/foto/${codigo}`;

  return (
    <div className="mx-auto max-w-3xl space-y-6 py-6 sm:py-10">
      {/* Faixa de prévia — deixa claro que é privado e ainda não está no ar */}
      <div className="rounded-xl border-2 border-warning/50 bg-warning-soft p-4 text-sm text-warning-dark">
        <strong className="block font-display text-base">Prévia privada do seu perfil</strong>
        {publicado
          ? <>Seu perfil já está publicado. Esta página é só sua e não aparece no Google.</>
          : <>Assim seu perfil vai ficar. Ele <strong>ainda não está público</strong> — ninguém vê por enquanto. Para colocar no ar, envie <strong>PUBLICAR PERFIL</strong> pelo seu WhatsApp. Para mudar algo, use BIO:, SERVICOS:, OFICIOS: ou mande uma foto.</>}
      </div>

      <header className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <div className="flex items-center gap-4">
          <div aria-hidden className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-accent-soft font-display text-2xl font-black text-accent-dark sm:h-20 sm:w-20 sm:text-3xl">
            {iniciais(p.nome)}
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-black leading-tight text-ink sm:text-3xl">{p.nome}</h1>
            <p className="mt-1 text-ink-soft">Pedreiro{cidadeLabel ? <> em {cidadeLabel}</> : null}</p>
            {p.oficios.length > 0 && <p className="mt-1 text-sm text-ink-soft">{p.oficios.join(" · ")}</p>}
          </div>
        </div>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          <span className="inline-flex min-h-12 items-center justify-center rounded-xl bg-accent px-5 py-3 font-display text-lg font-bold text-white opacity-80">Pedir orçamento</span>
          {p.whatsappUrl && (
            <span className="inline-flex min-h-12 items-center justify-center rounded-xl bg-success px-5 py-3 font-display text-lg font-bold text-white opacity-80">Chamar {primeiroNome} no WhatsApp</span>
          )}
        </div>
      </header>

      {p.bio && (
        <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 className="font-display text-xl font-black text-ink">Sobre</h2>
          <p className="mt-3 whitespace-pre-line leading-relaxed text-ink-soft">{p.bio}</p>
        </section>
      )}

      {p.fotos.length > 0 && (
        <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 className="font-display text-xl font-black text-ink">Fotos de obras</h2>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {p.fotos.map((f) => (
              <li key={f.codigo} className="overflow-hidden rounded-xl border border-ink/10 bg-paper-deep">
                {/* eslint-disable-next-line @next/next/no-img-element -- imagem servida por rota privada do token */}
                <img src={fotoSrc(f.codigo)} alt={`Foto de obra de ${primeiroNome}`} width={f.largura} height={f.altura} className="h-44 w-full object-cover sm:h-48" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {p.disponibilidade && (
        <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 className="font-display text-xl font-black text-ink">Disponibilidade</h2>
          {p.disponibilidade.aPartirDe && <p className="mt-2 text-ink-soft">Disponível a partir de <strong className="text-ink">{p.disponibilidade.aPartirDe}</strong>.</p>}
          {p.disponibilidade.dias.length > 0 && <p className="mt-1 text-ink-soft">Dias de atendimento: <strong className="text-ink">{p.disponibilidade.dias.join(", ")}</strong>.</p>}
        </section>
      )}

      {p.servicos.length > 0 && (
        <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
          <h2 className="font-display text-xl font-black text-ink">Serviços</h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {p.servicos.map((s) => <li key={s} className="rounded-full border border-line bg-accent-soft px-3 py-1.5 text-sm font-medium text-ink">{s}</li>)}
          </ul>
        </section>
      )}

      {!p.bio && !p.fotos.length && !p.servicos.length && (
        <p className="text-ink-soft">Seu rascunho ainda está vazio. Envie BIO: com sua apresentação, SERVICOS: com o que você faz e mande fotos de obra pelo WhatsApp.</p>
      )}
    </div>
  );
}
