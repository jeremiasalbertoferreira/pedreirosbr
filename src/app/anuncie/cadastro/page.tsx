import type { Metadata } from "next";
import Link from "next/link";
import { adsHabilitado } from "../../../lib/anuncios/config";
import { CATEGORIAS } from "../../../lib/anuncios/categorias";

export const metadata: Metadata = { title: "Criar conta de anunciante — PedreirosBR", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

function EmBreve() {
  return (
    <article className="mx-auto max-w-xl space-y-4 py-12 text-ink-soft">
      <h1 className="font-display text-3xl font-bold text-ink">Em breve</h1>
      <p>O autoatendimento de anunciantes ainda não está disponível. Quer conversar sobre anunciar no PedreirosBR? Veja a página <Link className="underline" href="/anuncie">Anuncie</Link>.</p>
    </article>
  );
}

const ERROS: Record<string, string> = {
  cnpj_invalido: "CNPJ inválido. Confira os dígitos.",
  categoria_invalida: "Categoria inválida.",
  aceite_obrigatorio: "É preciso aceitar os Termos do Anunciante.",
  razao_invalida: "Razão social inválida.",
  nome_invalido: "Nome de exibição inválido (até 40 caracteres).",
  email_invalido: "E-mail inválido.",
  whatsapp_invalido: "WhatsApp do responsável inválido.",
  site_invalido: "O site precisa ser um endereço https válido.",
  cnpj_inativo: "Este CNPJ consta como inapto. Fale com a gente.",
  limite: "Muitas tentativas. Tente de novo mais tarde.",
};

export default async function CadastroAnunciante({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  if (!adsHabilitado()) return <EmBreve />;
  const { erro } = await searchParams;
  return (
    <article className="mx-auto max-w-xl space-y-5 py-12 text-ink-soft">
      <h1 className="font-display text-3xl font-bold text-ink">Criar conta de anunciante</h1>
      <p>Cadastre sua empresa (CNPJ) para anunciar no PedreirosBR. O acesso é por WhatsApp, sem senha.</p>
      {erro && <p className="rounded-xl bg-danger-soft p-3 text-sm text-danger">{ERROS[erro] ?? "Não foi possível cadastrar. Confira os dados."}</p>}
      <form method="post" action="/anuncie/cadastro/enviar" className="space-y-3">
        <label className="block text-sm font-semibold text-ink">CNPJ
          <input name="cnpj" required className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <label className="block text-sm font-semibold text-ink">Razão social
          <input name="razaoSocial" required maxLength={200} className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <label className="block text-sm font-semibold text-ink">Nome que aparece no anúncio
          <input name="nomeExibicao" required maxLength={40} className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <label className="block text-sm font-semibold text-ink">Site (https, opcional)
          <input name="site" type="url" className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <label className="block text-sm font-semibold text-ink">E-mail de contato
          <input name="emailContato" type="email" required className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <label className="block text-sm font-semibold text-ink">WhatsApp do responsável
          <input name="whatsappResponsavel" required className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5" />
        </label>
        <label className="block text-sm font-semibold text-ink">Categoria
          <select name="categoria" required className="mt-1 block w-full rounded-lg border border-ink/20 p-2.5">
            {CATEGORIAS.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
          </select>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="aceiteTermos" value="1" required className="mt-1" />
          <span>Li e aceito os <Link className="underline" href="/anuncie/termos">Termos do Anunciante</Link> e a <Link className="underline" href="/anuncie/transparencia">transparência</Link>.</span>
        </label>
        <button type="submit" className="inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">Criar conta</button>
      </form>
      <p className="text-sm">Já tem conta? <Link className="underline" href="/anuncie/entrar">Entrar</Link>.</p>
    </article>
  );
}
