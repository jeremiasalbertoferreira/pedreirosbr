import type { Metadata } from "next";
import Link from "next/link";
import { SITE_URL } from "../../oficios";
import { UFS } from "../../lib/data/ufs";
import { CIDADES, getCidade } from "../../lib/data/cidades";
import { CadastroProfissional } from "../../components/CadastroProfissional";
import { prisma } from "../../lib/db";
import {
  pedidosGratisLimite,
  textoFaixaCobranca,
  textoAssinaturaMensal,
  estadoCobranca,
  propostaFormulario,
  avisoPrecoPorteVigente,
  textoNovidadePrecoPorPorte,
} from "../../lib/proposta";

// Lê o estado da cobrança a cada requisição (fase 3b): os números e o texto "em implantação"
// são calculados no request, para um redeploy que só liga a cobrança em runtime passar a valer.
export const dynamic = "force-dynamic";

// generateMetadata (não `export const metadata`): a descrição contém os números e o estado da
// cobrança, que precisam ser lidos do ambiente vivo, não congelados no build.
export async function generateMetadata(): Promise<Metadata> {
  const gratis = pedidosGratisLimite();
  const faixaCliente = textoFaixaCobranca();
  const estado = estadoCobranca();
  const metaCobranca = estado === "ativa"
    ? `Os primeiros ${gratis} clientes grátis, depois ${faixaCliente} ou assinatura mensal`
    : estado === "pausada"
      ? `A cobrança está temporariamente pausada: os primeiros ${gratis} clientes grátis, depois ${faixaCliente} ou assinatura mensal`
      : `A cobrança está em implantação: os primeiros ${gratis} clientes grátis, depois ${faixaCliente} ou assinatura mensal`;
  return {
    title: "Para pedreiros: perfil grátis e clientes de obra no WhatsApp",
    description:
      `Crie seu perfil de pedreiro grátis e escolha receber contatos de clientes da sua cidade. ${metaCobranca} — ` +
      `você recebe o preço antes e só paga se aceitar. Sem fidelidade, sem exclusividade e sem garantia de quantidade.`,
    alternates: { canonical: `${SITE_URL}/para-pedreiros` },
  };
}

/**
 * Página de oferta ao pedreiro (modelo novo). Perfil grátis e preferência de receber contatos já
 * valem; a cobrança (clientes grátis, por cliente ou assinatura) é apresentada como "em implantação"
 * enquanto MODELO_POR_CLIENTE_ATIVO estiver desligado. Sem datas, sempre com aceite antes de cobrar.
 */
/**
 * Pré-preenchimento do recrutamento (fase 17): o convite ao candidato aponta para
 * /para-pedreiros?ref=<conviteToken>&cidade=<slug>. O `ref` é a credencial de convite de ALTA ENTROPIA e
 * USO ÚNICO (32 hex), distinta do código do operador — não expõe id interno nem dado do cliente e NÃO
 * devolve o nome do candidato. Resolve só a CIDADE (do ref ou do parâmetro). Parâmetro inválido é ignorado
 * sem erro. Nada é alterado no banco só por abrir a página.
 */
async function prefillRecrutamento(sp: { ref?: string; cidade?: string }) {
  const ref = typeof sp.ref === "string" && /^[a-f0-9]{32}$/.test(sp.ref) ? sp.ref : undefined;
  let territorySlug: string | undefined;
  if (ref) {
    const cand = await prisma.candidatoCaptacao.findUnique({ where: { conviteToken: ref }, select: { territorySlug: true } }).catch(() => null);
    if (cand) territorySlug = cand.territorySlug;
  }
  if (!territorySlug && typeof sp.cidade === "string" && /^[a-z0-9-]{2,80}$/.test(sp.cidade)) territorySlug = sp.cidade;
  const cidade = territorySlug ? getCidade(territorySlug) : undefined;
  return { ref, ufInicial: cidade?.uf, cidadeInicial: cidade?.slug };
}

export default async function ParaPedreirosPage({ searchParams }: { searchParams: Promise<{ ref?: string; cidade?: string }> }) {
  const sp = await searchParams;
  const prefill = await prefillRecrutamento(sp);
  const proposta = propostaFormulario();
  const gratis = pedidosGratisLimite();
  const faixaCliente = textoFaixaCobranca();
  const assinatura = textoAssinaturaMensal();
  const estado = estadoCobranca();
  const emImplantacao = estado !== "ativa"; // implantação OU pausada: a cobrança não está ativa agora
  const prefixo = estado === "pausada" ? "Cobrança pausada: " : estado === "implantacao" ? "Em implantação: " : "";
  const fraseRecebimento = estado === "ativa"
    ? "você passa a recebê-los no WhatsApp"
    : estado === "pausada"
      ? "a cobrança está temporariamente pausada e, por enquanto, nada é cobrado"
      : "o recebimento está sendo liberado por aqui";
  return (
    <div className="space-y-12">

      {/* Hero */}
      <section className="pt-6">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">Para pedreiros</p>
        <h1 className="mt-2 max-w-3xl font-display text-4xl font-black leading-tight text-ink sm:text-5xl">
          Clientes de obra da sua cidade, direto no seu WhatsApp.
        </h1>
        <p className="mt-4 max-w-2xl text-lg text-ink-soft">
          Donos de obra usam nossas calculadoras e pedem contato de um profissional. Crie seu perfil de graça e já
          escolha receber esses contatos — {fraseRecebimento}.
          {" "}{emImplantacao
            ? `Como a cobrança vai funcionar: os primeiros ${gratis} clientes grátis; depois, ${faixaCliente} ou a assinatura de ${assinatura}/mês.`
            : `Os primeiros ${gratis} clientes são grátis; depois, ${faixaCliente} ou a assinatura de ${assinatura}/mês.`}
          {" "}Antes de qualquer cobrança você recebe o preço e só paga se aceitar. Sem fidelidade, sem exclusividade e sem garantia de quantidade.
        </p>
        <p className="mt-4 text-sm text-ink-soft">
          Monte seu perfil pelo WhatsApp (por texto ou áudio), veja a prévia e publique quando quiser.{" "}
          <Link href="/pedreiro/exemplo" className="font-semibold text-accent-dark underline">Veja um exemplo de como fica</Link>.
        </p>
      </section>

      {/* Aviso de novidade (fase 19): preço por tamanho da obra. Discreto, por 30 dias a partir da mudança. */}
      {avisoPrecoPorteVigente() && (
        <section className="max-w-3xl">
          <p className="rounded-xl border border-line bg-paper p-3 text-sm text-ink-soft">{textoNovidadePrecoPorPorte()}</p>
        </section>
      )}

      {/* Formulário */}
      <section className="max-w-3xl">
        <CadastroProfissional ufs={UFS} cidades={CIDADES} proposta={proposta}
          ufInicial={prefill.ufInicial} cidadeInicial={prefill.cidadeInicial}
          refInicial={prefill.ref} />
      </section>

      {/* Como funciona */}
      <section>
        <h2 className="font-display text-2xl font-black text-ink">Como funciona</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {[
            {
              n: "01",
              t: "Perfil grátis",
              d: "Nome, WhatsApp e cidade. Grátis, sem compromisso e sem cobrança. Para publicar seu perfil público, envie PUBLICAR PERFIL pelo WhatsApp e divulgue o link a quem quiser.",
            },
            {
              n: "02",
              t: `Primeiros ${gratis} clientes grátis`,
              d: `${prefixo}Quando um cliente da sua cidade pede contato, você recebe no WhatsApp. Os primeiros ${gratis} são de graça, para você ver se o site funciona. Nunca garantimos quantidade de pedidos.`,
            },
            {
              n: "03",
              t: "Você decide antes de pagar",
              d: `${prefixo}Depois dos ${gratis} grátis, ${faixaCliente}: você vê o serviço, a região e o valor, e só recebe o telefone depois de aceitar e pagar. Ou assine ${assinatura}/mês e receba todos, sem pagar por contato. Cancela quando quiser.`,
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
              {estado === "ativa" ? "Os" : estado === "pausada" ? "Quando a cobrança voltar, os" : "Quando a cobrança entrar, os"} primeiros {gratis} clientes não custam nada. Você avalia o valor de cada contato para o seu negócio antes de pagar qualquer coisa.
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
