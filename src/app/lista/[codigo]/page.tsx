import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "../../../lib/db";
import { getCidade } from "../../../lib/data/cidades";
import { UFS } from "../../../lib/data/ufs";
import { getOficioAtivo } from "../../../oficios";
import { getQuantidade } from "../../../lib/quantidades";
import { lerConfigMonetizacao } from "../../../lib/monetizacao/config";
import { MateriaisParaObra } from "../../../components/MateriaisParaObra";
import { listaDisponivel, listaDoResultado, LISTA_COMPRAS_DIAS } from "../../../lib/lista-compras";
import { temKitDeMateriais } from "../../../lib/conteudo/kits";

// Lista de materiais do pedido (fase 18): lida no runtime (banco + kill switch). noindex, fora do sitemap,
// sem PII na página — só serviço, cidade/UF, data, a lista e os botões de loja.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sua lista de materiais",
  robots: { index: false, follow: false },
  // O token vai no caminho da URL: no-referrer evita que ele vaze no cabeçalho Referer de navegações internas.
  // (Os links de loja já usam rel="...noreferrer".)
  referrer: "no-referrer",
};

/** Token hexadecimal de 64 caracteres (256 bits). Formato inválido não bate com nenhum pedido. */
const TOKEN = /^[a-f0-9]{64}$/;

function nomeDoServico(slug: string): string {
  return getQuantidade(slug)?.nome ?? getOficioAtivo().servicos.find((s) => s.slug === slug)?.nome ?? slug;
}

function localDoPedido(territorySlug: string): string | null {
  const cidade = getCidade(territorySlug);
  if (cidade) return `${cidade.nome} (${cidade.uf})`;
  const m = /^uf-([a-z]{2})$/.exec(territorySlug);
  const uf = m ? UFS.find((u) => u.uf.toLowerCase() === m[1]) : undefined;
  return uf ? uf.nome : null;
}

export default async function ListaPage({ params }: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await params;
  if (!TOKEN.test(codigo)) notFound();
  const lead = await prisma.lead.findUnique({ where: { listaToken: codigo } });
  if (!lead || !listaDisponivel(lead)) notFound();
  const materiais = listaDoResultado(lead.resultado);
  if (materiais.length === 0) notFound();

  const { afiliados } = lerConfigMonetizacao();
  const servicoNome = nomeDoServico(lead.servico);
  const local = localDoPedido(lead.territorySlug);
  const data = lead.createdAt.toLocaleDateString("pt-BR");
  const temKit = temKitDeMateriais(lead.servico);

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-8 sm:py-10">
      <header>
        <p className="text-sm font-semibold uppercase tracking-wide text-accent-dark">Sua lista de materiais</p>
        <h1 className="mt-1 font-display text-2xl font-black text-ink sm:text-3xl">{servicoNome}{local ? ` — ${local}` : ""}</h1>
        <p className="mt-1 text-sm text-ink-soft">Lista salva em {data}. Fica disponível por {LISTA_COMPRAS_DIAS} dias.</p>
      </header>

      <p className="rounded-xl bg-paper-deep p-4 text-sm text-ink-soft">
        Estimativa feita pela calculadora. Antes de comprar, confirme com o profissional que vai fazer a obra —
        ele pode ajustar marcas e quantidades.
      </p>

      <MateriaisParaObra
        materiais={materiais}
        afiliados={afiliados}
        calculadora={lead.servico}
        titulo="Materiais estimados"
        mostrarSemAfiliado
        pagina="/lista"
      />

      <section className="rounded-2xl border border-ink/10 bg-white p-5 text-sm text-ink-soft">
        <p className="font-semibold text-ink">Quer entender melhor o que vai precisar?</p>
        <ul className="mt-2 space-y-1">
          {temKit && (
            <li><Link href={`/materiais/${lead.servico}`} className="font-semibold text-accent-dark underline">Ver o kit completo de {servicoNome.toLowerCase()}</Link> (materiais, ferramentas e EPI).</li>
          )}
          <li><Link href={`/calculadoras/${lead.servico}`} className="font-semibold text-accent-dark underline">Refazer o cálculo na calculadora</Link> para a sua obra.</li>
        </ul>
      </section>

      <p className="text-xs text-ink-soft">
        Esta página mostra apenas a lista de materiais do cálculo, sem dados pessoais. Guarde o endereço para
        voltar a ela. As quantidades são estimativas; preço, estoque e prazo são das lojas e podem mudar.
      </p>
    </div>
  );
}
