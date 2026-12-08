import type { Metadata } from "next";
import Link from "next/link";
import { getOficioAtivo, SITE_URL } from "../../oficios";
import { UFS } from "../../lib/data/ufs";
import { CIDADES } from "../../lib/data/cidades";
import { Calculadora } from "../../components/Calculadora";
import { lerConfigMonetizacao } from "../../lib/monetizacao/config";
import { modeloPorClienteAtivo, pedidosGratisLimite, textoPrecoPorCliente, textoAssinaturaMensal } from "../../lib/proposta";

const oficio = getOficioAtivo();

// O CTA ao pedreiro mostra o estado da cobrança (grátis/preços ou "em implantação"): renderiza a cada
// requisição para valer sem rebuild quando a cobrança é ligada só em runtime (fase 3b). A metadata não
// traz número nem estado, então segue estática.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Quanto cobrar em 2026 — guia do pedreiro",
  description: "Organize seu orçamento: materiais, mão de obra, deslocamento e imprevistos. Simulações preliminares por estado e gerador de PDF gratuito.",
  alternates: { canonical: `${SITE_URL}/quanto-cobrar` },
};

/**
 * SEO de dupla intenção (loop 5.1): o pedreiro busca "quanto cobrar",
 * cai aqui, usa a ferramenta — e entra na base de oferta.
 */
export default function QuantoCobrarPage() {
  const servicos = oficio.servicos;
  const { afiliados } = lerConfigMonetizacao();
  const cobrancaAtiva = modeloPorClienteAtivo();
  const gratis = pedidosGratisLimite();
  const textoCobranca = cobrancaAtiva
    ? `Os primeiros ${gratis} clientes são grátis; depois, ${textoPrecoPorCliente()} por cliente ou a assinatura de ${textoAssinaturaMensal()}/mês.`
    : `A cobrança está em implantação (primeiros ${gratis} clientes grátis, depois por cliente ou assinatura).`;

  return (
    <div className="space-y-8 py-8 sm:py-10">

      <div data-answer-block>
        <h1 className="text-3xl font-extrabold text-neutral-900">Quanto cobrar em 2026, pedreiro?</h1>
        <p className="mt-3 max-w-2xl text-lg text-neutral-600">
          <strong>Material não é seu lucro.</strong> Liste custos de materiais, mão de obra, deslocamento e outros gastos.
          Defina sua margem conforme o escopo e os riscos do serviço. A simulação abaixo usa fatores internos por estado;
          não é tabela de preços obrigatória nem recomendação de margem.
        </p>
        <Link href="/metodologia" className="mt-3 inline-block text-orange-800 underline">Veja a metodologia e as limitações</Link>
      </div>

      <section>
        <h2 className="mb-4 text-2xl font-bold text-neutral-900">Calcule seu preço agora</h2>
        <Calculadora servico={servicos[0]} ufs={UFS} cidades={CIDADES} afiliados={afiliados} />
        <div className="mt-4 flex flex-wrap gap-2">
          {servicos.slice(1).map((s) => (
            <Link key={s.slug} href={`/calculadoras/${s.slug}`} className="rounded-full border border-orange-200 bg-white px-4 py-2 text-sm hover:border-orange-400">
              {s.perguntaProfissional}
            </Link>
          ))}
        </div>
      </section>

      <section className="rounded-xl bg-white p-6">
        <h2 className="text-lg font-bold text-neutral-900">Os 3 erros que fazem pedreiro perder dinheiro</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-neutral-700">
          <li><strong>Cobrar só a diária sem medir o serviço.</strong> Uma diária de R$ 250 que vira 12 dias num serviço de 8 é prejuízo de R$ 1.000.</li>
          <li><strong>Esquecer o custo invisível:</strong> deslocamento, ajudante, ferramenta própria e retrabalho entram no preço ou saem do seu bolso.</li>
          <li><strong>Não dar orçamento por escrito.</strong> Registre escopo, materiais, prazos e condições para facilitar o entendimento entre as partes — use o gerador grátis abaixo.</li>
        </ol>
        <Link href="/orcamento" className="mt-4 inline-block rounded-lg bg-orange-700 px-5 py-2.5 font-semibold text-white hover:bg-orange-800">
          Gerar meu orçamento em PDF grátis
        </Link>
      </section>

      <section className="rounded-xl bg-neutral-900 p-6 text-white">
        <h2 className="text-lg font-bold">Quer que o cliente chegue até você?</h2>
        <p className="mt-2 text-white/80">
          Crie seu perfil de pedreiro de graça e escolha receber contatos de clientes da sua cidade no WhatsApp.
          {" "}{textoCobranca} Antes de qualquer cobrança você recebe o preço e só paga se aceitar. Sem fidelidade e sem exclusividade.
        </p>
        <Link
          href="/para-pedreiros?utm_source=site&utm_medium=cta&utm_campaign=para-pedreiros"
          className="mt-4 inline-block rounded-lg bg-orange-600 px-5 py-2.5 font-semibold text-white hover:bg-orange-700"
        >
          Criar meu perfil grátis
        </Link>
      </section>
    </div>
  );
}
