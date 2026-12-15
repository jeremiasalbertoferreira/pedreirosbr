import type { Metadata } from "next";
import Link from "next/link";
import { adsHabilitado } from "../../../lib/anuncios/config";

export const metadata: Metadata = { title: "Entrar — Anunciante PedreirosBR", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default function EntrarAnunciante() {
  if (!adsHabilitado()) {
    return (
      <article className="mx-auto max-w-xl space-y-4 py-12 text-ink-soft">
        <h1 className="font-display text-3xl font-bold text-ink">Em breve</h1>
        <p>O acesso de anunciantes ainda não está disponível. Veja a página <Link className="underline" href="/anuncie">Anuncie</Link>.</p>
      </article>
    );
  }
  return (
    <article className="mx-auto max-w-xl space-y-5 py-12 text-ink-soft">
      <h1 className="font-display text-3xl font-bold text-ink">Entrar</h1>
      <p>Informe o CNPJ ou o WhatsApp do responsável. Geramos um link de acesso que você envia pelo WhatsApp.</p>
      <form method="post" action="/anuncie/entrar/enviar" className="space-y-3">
        <label className="block text-sm font-semibold text-ink">CNPJ ou WhatsApp do responsável
          <input name="identificador" required className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <button type="submit" className="inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">Gerar link de acesso</button>
      </form>
      <p className="text-sm">Ainda não tem conta? <Link className="underline" href="/anuncie/cadastro">Criar conta de anunciante</Link>.</p>
    </article>
  );
}
