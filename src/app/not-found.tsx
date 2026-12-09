import type { Metadata } from "next";
import Link from "next/link";

// Página 404 em pt-BR (fase 14, F16). O Next já injeta <meta name="robots" content="noindex">
// quando o status é 404; reforçamos no metadata para o caso de navegação client-side.
export const metadata: Metadata = {
  title: { absolute: "Página não encontrada | PedreirosBR" },
  robots: { index: false, follow: false },
};

export default function NaoEncontrada() {
  return (
    <section className="mx-auto max-w-xl py-16 text-center sm:py-24">
      <p aria-hidden="true" className="font-display text-5xl font-black text-accent">404</p>
      <h1 className="mt-4 font-display text-3xl font-black tracking-tight text-ink sm:text-4xl">
        Não achamos esta página
      </h1>
      <p className="mt-3 text-ink-soft">
        O endereço pode ter mudado ou não existe mais. Você pode calcular sua obra ou voltar ao início.
      </p>
      <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
        <Link
          href="/calculadoras"
          className="inline-flex min-h-12 items-center justify-center rounded-xl bg-accent px-7 py-3 font-display text-lg font-bold text-white shadow-[0_4px_0_0_#9A3412] transition hover:translate-y-0.5 hover:shadow-none"
        >
          Calcular minha obra
        </Link>
        <Link
          href="/"
          className="inline-flex min-h-12 items-center justify-center rounded-xl border border-ink/30 px-7 py-3 font-display text-lg font-bold text-ink transition hover:border-accent hover:text-accent-dark"
        >
          Voltar ao início
        </Link>
      </div>
      <p className="mt-8 text-sm text-ink-soft">
        Procurando preços na sua cidade?{" "}
        <Link href="/calculadoras" className="font-semibold text-accent-dark underline underline-offset-4">
          Veja as calculadoras
        </Link>{" "}
        e escolha onde é a obra.
      </p>
    </section>
  );
}
