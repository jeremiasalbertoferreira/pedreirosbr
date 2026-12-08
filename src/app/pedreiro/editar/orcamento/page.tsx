import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { COOKIE_SESSAO, sessaoAtual } from "../../../../lib/perfil-publico/sessao";
import { perfilPublicoHabilitado } from "../../../../lib/perfil-publico/config";
import { prisma } from "../../../../lib/db";
import { STATUS_SEM_PERFIL, urlPerfil } from "../../../../lib/perfil-publico/dados";
import { nomesEspecialidades } from "../../../../oficios/especialidades";
import { getOficioAtivo } from "../../../../oficios";
import { ofertaProTexto } from "../../../../lib/proposta";
import { OrcamentoPdfPedreiro } from "../../../../components/OrcamentoPdfPedreiro";

// Área logada, sempre dinâmica e nunca indexada (usa a sessão do link mágico, cookie em /pedreiro/editar).
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Gerar orçamento em PDF | PedreirosBR" }, robots: { index: false, follow: false } };

const CARTAO = "rounded-2xl border border-ink/10 bg-white p-5 sm:p-7";

export default async function OrcamentoPdfPage() {
  const container = "mx-auto max-w-2xl space-y-5 py-6 sm:py-10";
  if (!perfilPublicoHabilitado()) {
    return <div className={container}><div className={CARTAO}><p className="text-ink-soft">Indisponível no momento.</p></div></div>;
  }
  const cookieStore = await cookies();
  const sessao = await sessaoAtual(cookieStore.get(COOKIE_SESSAO)?.value);
  if (!sessao) {
    return (
      <div className={container}>
        <div className={CARTAO}>
          <h1 className="font-display text-2xl font-black text-ink">Gerar orçamento em PDF</h1>
          <p className="mt-2 text-ink-soft">Para gerar um orçamento, envie <strong>ORCAMENTO</strong> pelo WhatsApp cadastrado. Você recebe um link que abre esta página por 2 horas.</p>
        </div>
      </div>
    );
  }
  const p = await prisma.professional.findUnique({
    where: { id: sessao.professionalId },
    select: { nome: true, slug: true, whatsapp: true, status: true, verifiedAt: true, perfilOficios: true, oficio: true, perfilPublicoOptIn: true },
  });
  if (!p || !p.verifiedAt || STATUS_SEM_PERFIL.includes(p.status)) {
    return <div className={container}><div className={CARTAO}><p className="text-ink-soft">Seu cadastro não está ativo. Cadastre-se de novo em <Link className="underline" href="/para-pedreiros">para-pedreiros</Link>.</p></div></div>;
  }
  // Ofícios do perfil; sem eles, cai no ofício principal do cadastro (ex.: "Pedreiro (geral)").
  const oficios = p.perfilOficios.length ? nomesEspecialidades(p.perfilOficios) : nomesEspecialidades([p.oficio]);
  // Link do perfil só quando publicado; sem perfil publicado, o rodapé do PDF não aponta para a home.
  const perfilUrl = p.slug && p.perfilPublicoOptIn ? urlPerfil(p.slug) : "";
  return (
    <div className={container}>
      <header className={CARTAO}>
        <h1 className="font-display text-2xl font-black text-ink">Gerar orçamento em PDF</h1>
        <p className="mt-2 text-ink-soft">O orçamento é seu. Escolha o serviço para puxar as quantidades e materiais das calculadoras; você digita a mão de obra e os valores.</p>
        <Link href="/pedreiro/editar" className="mt-3 inline-block text-sm font-semibold text-accent-dark underline">← Voltar à edição do perfil</Link>
      </header>
      <OrcamentoPdfPedreiro
        profissional={p.nome.trim()}
        oficios={oficios}
        whatsapp={p.whatsapp}
        perfilUrl={perfilUrl}
        dominio={getOficioAtivo().dominio}
        ofertaPro={ofertaProTexto()}
      />
    </div>
  );
}
