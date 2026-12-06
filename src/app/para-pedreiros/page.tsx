import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../oficios";
import { UFS } from "../../lib/data/ufs";
import { CIDADES } from "../../lib/data/cidades";
import { CadastroProfissional } from "../../components/CadastroProfissional";


export const metadata: Metadata = {
  title: "Para pedreiros: receba clientes de obra da sua cidade no WhatsApp",
  description:
    "Cadastro gratuito na fila. Oferta de R$ 97/mês quando a cidade reunir pedidos confirmados suficientes, houver pedido aguardando e vaga disponível. Um profissional por cidade, sem garantia de pedidos ou contratação.",
  alternates: { canonical: `${SITE_URL}/para-pedreiros` },
};

/**
 * Página de oferta — fase 2 engatilhada.
 * Hoje: captura a fila de espera por território (tabela Professional).
 * Quando o organismo despertar uma cidade (assinaturaAtiva), os primeiros da
 * fila são chamados para assinar e receber os leads daquela cidade.
 */
export default function ParaPedreirosPage() {
  return (
    <div className="space-y-12">

      {/* Hero */}
      <section className="pt-6">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">Para pedreiros</p>
        <h1 className="mt-2 max-w-3xl font-display text-4xl font-black leading-tight text-ink sm:text-5xl">
          Clientes de obra da sua cidade, direto no seu WhatsApp.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-ink-soft">
          Donos de obra podem usar nossas calculadoras e solicitar contato de um profissional.
          Quando sua cidade reunir pedidos confirmados suficientes e houver um aguardando, a vaga exclusiva é oferecida
          ao primeiro da fila por R$ 97/mês, e você vê quantos pedidos existem antes de pagar. Não há garantia de quantidade de pedidos ou de fechamento de serviços.
        </p>
      </section>

      {/* Formulário */}
      <section className="max-w-3xl">
        <CadastroProfissional ufs={UFS} cidades={CIDADES} />
      </section>

      {/* Como funciona */}
      <section>
        <h2 className="font-display text-2xl font-black text-ink">Como funciona</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {[
            {
              n: "01",
              t: "Você entra na fila",
              d: "Nome, WhatsApp e cidade. Grátis, sem compromisso. Um território por profissional: quem chega primeiro, fica na frente.",
            },
            {
              n: "02",
              t: "A vaga fica disponível",
              d: "Quando a cidade reúne pedidos confirmados suficientes, há ao menos um aguardando e a vaga está disponível, o primeiro profissional da fila recebe o convite no WhatsApp e tem 48 horas para responder. Não há prazo garantido para isso.",
            },
            {
              n: "03",
              t: "Cliente no seu WhatsApp",
              d: "Você responde QUERO, vê o preço de R$ 97/mês e quantos pedidos aguardam, e paga por Pix, boleto ou cartão. Ativada a vaga, recebe os pedidos autorizados dos últimos 7 dias e os novos, com serviço e telefone do cliente.",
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
            <p className="font-display text-3xl font-black text-accent-dark">1 serviço</p>
            <p className="mt-1 text-sm text-ink-soft">
              Avalie o valor de cada oportunidade para seu negócio. A assinatura não garante faturamento nem contratação.
            </p>
          </div>
          <div>
            <p className="font-display text-3xl font-black text-accent-dark">Exclusivo</p>
            <p className="mt-1 text-sm text-ink-soft">
              Um profissional por cidade. A vaga é reservada na emissão da cobrança; sem o pagamento da primeira mensalidade, a reserva é cancelada e a vez passa ao próximo.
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
        <h2 className="font-display text-2xl font-black">Enquanto sua cidade não abre…</h2>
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
