import type { Metadata } from "next";
import Link from "next/link";

// Página estática de exemplo: fictícia, fora de índice e fora do sitemap. Sem telefone real, sem pedido real.
export const metadata: Metadata = {
  title: { absolute: "Exemplo de perfil de pedreiro | PedreirosBR" },
  description: "Exemplo fictício de como fica o perfil público de um pedreiro no PedreirosBR.",
  robots: { index: false, follow: false },
};

const EXEMPLO = {
  nome: "José Exemplo da Silva",
  cidade: "Uberlândia (MG)",
  oficios: ["Pedreiro (geral)", "Alvenaria", "Reboco e revestimento"],
  bio: "Sou pedreiro há 15 anos e atendo a região central e os bairros vizinhos. Faço alvenaria, reboco, contrapiso e pequenos reparos. Trabalho limpo e explico cada etapa antes de começar.",
  servicos: ["Alvenaria e levantamento de paredes", "Reboco e chapisco", "Contrapiso e concretagem", "Construção de muro"],
  dias: "Segunda a sábado",
};

export default function PerfilExemploPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 py-6 sm:py-10">
      {/* Faixa grande: deixa claríssimo que é fictício */}
      <div className="rounded-xl border-2 border-warning/50 bg-warning-soft p-4 text-center">
        <p className="font-display text-base font-black text-warning-dark sm:text-lg">
          EXEMPLO — perfil fictício para mostrar como fica
        </p>
        <p className="mt-1 text-sm text-warning-dark">Esta pessoa não existe. Não há telefone real nem pedido real nesta página.</p>
      </div>

      <header className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <div className="flex items-center gap-4">
          <div aria-hidden className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-accent-soft font-display text-2xl font-black text-accent-dark sm:h-20 sm:w-20 sm:text-3xl">
            JE
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-black leading-tight text-ink sm:text-3xl">{EXEMPLO.nome}</h1>
            <p className="mt-1 text-ink-soft">Pedreiro em {EXEMPLO.cidade}</p>
            <p className="mt-1 text-sm text-ink-soft">{EXEMPLO.oficios.join(" · ")}</p>
          </div>
        </div>
        <div className="mt-5">
          {/* Botão só ilustrativo: não gera pedido real (é um exemplo). */}
          <span aria-disabled className="inline-flex min-h-12 cursor-not-allowed items-center justify-center rounded-xl bg-accent px-5 py-3 font-display text-lg font-bold text-white opacity-70">
            Pedir orçamento
          </span>
          <p className="mt-2 text-xs text-ink-soft">(No perfil de verdade, este botão leva o cliente a pedir um orçamento ao profissional.)</p>
        </div>
      </header>

      <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <h2 className="font-display text-xl font-black text-ink">Sobre</h2>
        <p className="mt-3 whitespace-pre-line leading-relaxed text-ink-soft">{EXEMPLO.bio}</p>
      </section>

      <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <h2 className="font-display text-xl font-black text-ink">Fotos de obras</h2>
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex h-44 items-center justify-center rounded-xl border border-dashed border-ink/20 bg-paper-deep text-sm text-ink-soft sm:h-48">
              Foto de obra (exemplo)
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-ink-soft">No perfil de verdade, as fotos são enviadas pelo profissional e conferidas pelo PedreirosBR.</p>
      </section>

      <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <h2 className="font-display text-xl font-black text-ink">Disponibilidade</h2>
        <p className="mt-2 text-ink-soft">Dias de atendimento: <strong className="text-ink">{EXEMPLO.dias}</strong>.</p>
      </section>

      <section className="rounded-2xl border border-ink/10 bg-white p-5 sm:p-8">
        <h2 className="font-display text-xl font-black text-ink">Serviços</h2>
        <ul className="mt-3 flex flex-wrap gap-2">
          {EXEMPLO.servicos.map((s) => <li key={s} className="rounded-full border border-line bg-accent-soft px-3 py-1.5 text-sm font-medium text-ink">{s}</li>)}
        </ul>
      </section>

      <section className="rounded-2xl bg-ink p-5 text-paper sm:p-8">
        <h2 className="font-display text-xl font-black">É pedreiro? Tenha seu perfil grátis</h2>
        <p className="mt-2 text-sm text-paper/80">Crie o seu, monte pelo WhatsApp e publique quando quiser. Só vai ao ar com o seu PUBLICAR.</p>
        <Link href="/para-pedreiros" className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">
          Quero meu perfil
        </Link>
      </section>

      <p className="text-xs text-ink-soft">Perfil fictício, só para ilustrar. Preço, prazo e execução são sempre combinados com o profissional. O PedreirosBR não verifica experiência nem avalia o trabalho.</p>
    </div>
  );
}
