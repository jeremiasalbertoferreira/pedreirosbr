import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../../oficios";
import { ANUNCIE } from "../../../lib/anuncie/conteudo";

export const metadata: Metadata = {
  title: "Por que você vê um anúncio aqui — PedreirosBR",
  description: "Como funcionam os anúncios do PedreirosBR: contextuais, sem cookie, sem perfil e sem dado pessoal. Como denunciar um anúncio.",
  alternates: { canonical: `${SITE_URL}/anuncie/transparencia` },
};

export default function Transparencia() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 py-12 text-ink-soft">
      <div data-answer-block>
        <h1 className="font-display text-3xl font-bold text-ink">Por que você vê este anúncio?</h1>
        <p className="mt-2">Você viu um anúncio marcado como “Patrocinado” porque ele combina com o <strong>contexto da página</strong> em que você está — a cidade, o serviço ou o cálculo de material. Nada mais.</p>
      </div>

      <section>
        <h2 className="text-xl font-semibold text-ink">Sem cookie, sem perfil, sem dado pessoal</h2>
        <p className="mt-2">Não usamos cookie de terceiros, não montamos perfil seu e não rastreamos você entre sites. O anunciante <strong>nunca</strong> recebe, pelo PedreirosBR, seu telefone, seu nome, seu pedido nem seu endereço de IP. Ele só vê números agregados (quantas vezes o anúncio apareceu e foi clicado), por dia, posição e cidade.</p>
        <p className="mt-2">Quando você <strong>clica</strong> e abre o site ou o WhatsApp do anunciante, aí sim o seu navegador se conecta diretamente à empresa — e, como em qualquer visita na internet, o site de destino pode ver o seu IP e passar a tratar seus dados conforme a política dele. Isso acontece só se você clicar; só a exibição do anúncio não entrega nada disso.</p>
      </section>

      <section>
        <h2 className="text-xl font-semibold text-ink">O anúncio nunca muda a escolha do profissional</h2>
        <p className="mt-2">O anúncio é totalmente separado do resto do site. Ele <strong>nunca</strong> altera a ordem dos profissionais, o encaminhamento do seu pedido, os preços ou o resultado das calculadoras.</p>
      </section>

      <section>
        <h2 className="text-xl font-semibold text-ink">Como denunciar um anúncio</h2>
        <p className="mt-2">Viu um anúncio enganoso ou fora do lugar? Escreva para <a className="underline" href={`mailto:${ANUNCIE.cta.email}`}>{ANUNCIE.cta.email}</a> com o que apareceu. Nós conferimos e, se for o caso, removemos.</p>
      </section>

      <p className="text-sm"><Link className="underline" href="/anuncie">Quer anunciar? Veja como funciona.</Link></p>
    </article>
  );
}
