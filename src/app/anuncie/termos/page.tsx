import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../../oficios";
import { TERMOS_ANUNCIANTE_VERSAO } from "../../../lib/anuncios/anunciante";

export const metadata: Metadata = {
  title: "Termos do Anunciante — PedreirosBR",
  description: "Termos do anunciante do PedreirosBR: pré-pago, moderação, categorias, devolução de saldo, suspensão por violação, NFS-e por recarga.",
  alternates: { canonical: `${SITE_URL}/anuncie/termos` },
};

export default function TermosAnunciante() {
  return (
    <article className="mx-auto max-w-3xl space-y-5 py-12 text-ink-soft">
      {/* REVISAR: texto jurídico — revisar com o responsável legal antes de ligar a vitrine em produção. */}
      <div data-answer-block>
        <h1 className="font-display text-3xl font-bold text-ink">Termos do Anunciante</h1>
        <p className="mt-2 text-sm">Versão {TERMOS_ANUNCIANTE_VERSAO}. Ao criar uma conta de anunciante no PedreirosBR, você aceita estes termos.</p>
      </div>
      <ol className="list-decimal space-y-3 pl-6">
        <li><strong>Pré-pago.</strong> Os anúncios são pagos com saldo pré-pago, recarregado por Pix. Sem fidelidade. O saldo não expira.</li>
        <li><strong>Devolução de saldo.</strong> O saldo não usado é devolvido a pedido, pelo nosso contato, sem multa.</li>
        <li><strong>Moderação.</strong> Todo criativo passa por moderação automática e pode ir à conferência humana. Reprovado não é exibido.</li>
        <li><strong>Categorias.</strong> Só aceitamos ramos ligados a obra. Categorias proibidas (crédito, apostas, bebida, tabaco, armas, saúde/remédio, política, cripto, conteúdo adulto, concorrentes de intermediação) não são aceitas.</li>
        <li><strong>Sem garantia.</strong> Não garantimos número de exibições, cliques, contatos nem resultados. As estimativas são orientativas.</li>
        <li><strong>Responsabilidade.</strong> Você é responsável pelo conteúdo do anúncio e pelo destino (site ou WhatsApp), inclusive por ofertas, preços e disponibilidade.</li>
        <li><strong>Suspensão.</strong> Podemos suspender a conta e pausar as campanhas em caso de violação destes termos, da lei ou das regras de identificação publicitária.</li>
        <li><strong>Identificação.</strong> Todo anúncio é exibido como “Patrocinado”, com o nome do anunciante, conforme o CDC (art. 36) e o CONAR (art. 28).</li>
        <li><strong>NFS-e.</strong> Emitimos nota fiscal de serviço por recarga paga.</li>
        <li><strong>Privacidade.</strong> Você nunca recebe dado pessoal de cliente: só agregados (impressões, cliques, contatos por dia, posição e cidade).</li>
      </ol>
      <p className="text-sm"><Link className="underline" href="/anuncie">Voltar para Anuncie</Link> · <Link className="underline" href="/anuncie/transparencia">Transparência</Link></p>
    </article>
  );
}
