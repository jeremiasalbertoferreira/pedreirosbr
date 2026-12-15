import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../oficios";
import { ANUNCIE } from "../../lib/anuncie/conteudo";

export const metadata: Metadata = {
  title: ANUNCIE.titulo,
  description: ANUNCIE.descricao,
  alternates: { canonical: `${SITE_URL}/anuncie` },
};

export default function Anuncie() {
  const contatoHref = `mailto:${ANUNCIE.cta.email}?subject=${encodeURIComponent("Anunciar no PedreirosBR")}`;
  return (
    <article className="mx-auto max-w-3xl space-y-6 py-12 text-ink-soft">
      <div data-answer-block>
        <h1 className="font-display text-3xl font-bold text-ink">{ANUNCIE.h1}</h1>
        <p className="mt-2">{ANUNCIE.intro}</p>
      </div>

      <section>
        <h2 className="text-xl font-semibold text-ink">Quem usa o site</h2>
        <p className="mt-2">{ANUNCIE.publico}</p>
      </section>

      <section>
        <h2 className="text-xl font-semibold text-ink">Formatos em preparação</h2>
        <ul className="mt-3 space-y-3">
          {ANUNCIE.formatos.map((f) => (
            <li key={f.titulo} className="rounded-2xl border border-ink/10 bg-white p-4">
              <p className="font-semibold text-ink">{f.titulo}</p>
              <p className="mt-1 text-sm">{f.texto}</p>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="text-xl font-semibold text-ink">Como protegemos quem usa o site</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          {ANUNCIE.protecoes.map((p) => <li key={p}>{p}</li>)}
        </ul>
      </section>

      <p className="rounded-xl bg-paper-deep p-4 text-sm">{ANUNCIE.emBreve}</p>

      <section className="rounded-2xl bg-ink p-6 text-paper">
        <h2 className="font-display text-xl font-black">{ANUNCIE.cta.rotulo}</h2>
        <p className="mt-2 text-sm text-paper/80">{ANUNCIE.cta.texto}</p>
        <a href={contatoHref} className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">
          {ANUNCIE.cta.rotulo}
        </a>
        <p className="mt-3 text-xs text-paper/70">
          Ou escreva para <a className="underline" href={`mailto:${ANUNCIE.cta.email}`}>{ANUNCIE.cta.email}</a>. Veja também a página de <Link className="underline" href="/contato">contato</Link>.
        </p>
      </section>
    </article>
  );
}
