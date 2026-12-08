import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../oficios";
import { UFS } from "../../lib/data/ufs";
import { CIDADES } from "../../lib/data/cidades";
import { CadastroProfissional } from "../../components/CadastroProfissional";
import {
  pedidosGratisLimite,
  textoPrecoPorCliente,
  textoAssinaturaMensal,
  propostaFormulario,
} from "../../lib/proposta";

const gratis = pedidosGratisLimite();
const precoCliente = textoPrecoPorCliente();
const assinatura = textoAssinaturaMensal();

export const metadata: Metadata = {
  title: "Para pedreiros: perfil grátis e clientes de obra no WhatsApp",
  description:
    `Crie seu perfil grátis e receba contatos de clientes da sua cidade. Os primeiros ${gratis} clientes são grátis; ` +
    `depois, ${precoCliente} por cliente (você decide antes de pagar) ou assinatura mensal. Sem fidelidade, sem exclusividade e sem garantia de quantidade.`,
  alternates: { canonical: `${SITE_URL}/para-pedreiros` },
};

/**
 * Página de oferta ao pedreiro (modelo novo). Perfil grátis, primeiros N clientes grátis,
 * depois por cliente ou assinatura — sempre com aceite antes de cobrar. Sem exclusividade.
 */
export default function ParaPedreirosPage() {
  const proposta = propostaFormulario();
  return (
    <div className="space-y-12">

      {/* Hero */}
      <section className="pt-6">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">Para pedreiros</p>
        <h1 className="mt-2 max-w-3xl font-display text-4xl font-black leading-tight text-ink sm:text-5xl">
          Clientes de obra da sua cidade, direto no seu WhatsApp.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-ink-soft">
          Donos de obra usam nossas calculadoras e pedem contato de um profissional. Você cria seu perfil de graça e
          recebe esses contatos: os primeiros {gratis} clientes são grátis. Depois disso, você decide antes de pagar —
          {" "}{precoCliente} por cliente ou a assinatura de {assinatura}/mês. Sem fidelidade, sem exclusividade e sem garantia de quantidade.
        </p>
      </section>

      {/* Formulário */}
      <section className="max-w-3xl">
        <CadastroProfissional ufs={UFS} cidades={CIDADES} proposta={proposta} />
      </section>

      {/* Como funciona */}
      <section>
        <h2 className="font-display text-2xl font-black text-ink">Como funciona</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {[
            {
              n: "01",
              t: "Perfil grátis",
              d: "Nome, WhatsApp e cidade. Grátis, sem compromisso e sem cobrança. Seu perfil público fica no ar para você divulgar a quem quiser.",
            },
            {
              n: "02",
              t: `Primeiros ${gratis} clientes grátis`,
              d: `Quando um cliente da sua cidade pede contato, você recebe no WhatsApp. Os primeiros ${gratis} são de graça, para você ver se o site funciona. Nunca garantimos quantidade de pedidos.`,
            },
            {
              n: "03",
              t: "Você decide antes de pagar",
              d: `Depois dos ${gratis} grátis, cada cliente custa ${precoCliente}: você vê o serviço e a região e só recebe o telefone depois de aceitar e pagar. Ou assine ${assinatura}/mês e receba todos, sem pagar por contato. Cancela quando quiser.`,
            },
          ].map((p) => (
            <div key={p.n} className="rounded-2xl bg-white p-6">
              <p className="font-display text-3xl font-black text-accent">{p.n}</p>
              <p className="mt-2 font-display text-lg font-bold text-ink">{p.t}</p>
              <p className="mt-1 text-sm text-ink-soft">{p.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Por que vale */}
      <section className="rounded-2xl bg-accent-soft p-6 sm:p-8">
        <h2 className="font-display text-2xl font-black text-ink">A conta que importa</h2>
        <div className="mt-4 grid gap-6 sm:grid-cols-3">
          <div>
            <p className="font-display text-3xl font-black text-accent-dark">Começa grátis</p>
            <p className="mt-1 text-sm text-ink-soft">
              Os primeiros {gratis} clientes não custam nada. Você avalia o valor de cada contato para o seu negócio antes de pagar qualquer coisa.
            </p>
          </div>
          <div>
            <p className="font-display text-3xl font-black text-accent-dark">Sem surpresa</p>
            <p className="mt-1 text-sm text-ink-soft">
              Ninguém é cobrado sem aceitar o preço do momento. Sem fidelidade e sem exclusividade: cada pedido do cliente vai a um único profissional.
            </p>
          </div>
          <div>
            <p className="font-display text-3xl font-black text-accent-dark">No WhatsApp</p>
            <p className="mt-1 text-sm text-ink-soft">
              Sem app novo, sem painel complicado. O cliente chega onde você já atende todo dia.
            </p>
          </div>
        </div>
      </section>

      {/* Ferramentas grátis */}
      <section className="rounded-2xl bg-ink p-6 text-paper sm:p-8">
        <h2 className="font-display text-2xl font-black">Ferramentas grátis para fechar mais serviços</h2>
        <p className="mt-2 text-paper/70">
          Use de graça as ferramentas que atraem os clientes pra cá — e feche mais serviços com os seus.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href="/orcamento" className="rounded-xl bg-accent px-5 py-3 font-display font-bold text-white hover:bg-accent-dark">
            Orçamento em PDF grátis
          </Link>
          <Link href="/quanto-cobrar" className="rounded-xl border border-paper/30 px-5 py-3 font-display font-bold text-paper hover:border-accent">
            Quanto cobrar em 2026
          </Link>
          <Link href="/calculadoras" className="rounded-xl border border-paper/30 px-5 py-3 font-display font-bold text-paper hover:border-accent">
            Calculadoras de obra
          </Link>
        </div>
      </section>
    </div>
  );
}
