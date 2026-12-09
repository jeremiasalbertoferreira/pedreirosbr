import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import { prisma } from "../../../lib/db";
import { COOKIE_SESSAO, sessaoPainelValida } from "../../../lib/metricas/painel-sessao";
import { resumoPainel, type MetricasCidade } from "../../../lib/metricas/consultas";
import { alertasAtivos, avaliarAlertas } from "../../../lib/metricas/alertas";
import { estadoDisjuntor } from "../../../lib/disjuntor";
import { estadoQualidadeWhatsapp } from "../../../lib/metricas/whatsapp-qualidade";
import { getCidade } from "../../../lib/data/cidades";
import { reaisDeCentavos } from "../../../lib/proposta";
import { getOficioAtivo } from "../../../oficios";

// Página de uso logado do operador: sempre dinâmica, nunca indexada.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Painel | PedreirosBR" }, robots: { index: false, follow: false } };

const JANELAS = [7, 30, 90] as const;

function pct(v: number | null): string { return v == null ? "—" : `${Math.round(v * 100)}%`; }
function tempo(seg: number | null): string {
  if (seg == null) return "—";
  if (seg < 3600) return `${Math.round(seg / 60)} min`;
  if (seg < 86400) return `${(seg / 3600).toFixed(1)} h`;
  return `${(seg / 86400).toFixed(1)} d`;
}
function nomeCidade(slug: string): string {
  if (slug === "Total") return "Total";
  if (slug === "_sem_cidade") return "(sem cidade)";
  const c = getCidade(slug);
  return c ? `${c.nome}/${c.uf}` : slug;
}

export default async function PainelPage({ searchParams }: { searchParams: Promise<{ dias?: string }> }) {
  const cookieStore = await cookies();
  // Sem sessão válida → 404 (o painel não revela que existe).
  if (!(await sessaoPainelValida(cookieStore.get(COOKIE_SESSAO)?.value))) notFound();

  const sp = await searchParams;
  const dias = JANELAS.includes(Number(sp.dias) as (typeof JANELAS)[number]) ? Number(sp.dias) : 30;

  const [resumo, disjuntor, qualidade, ativos, celulas] = await Promise.all([
    resumoPainel(prisma, dias),
    estadoDisjuntor(prisma),
    estadoQualidadeWhatsapp(prisma),
    alertasAtivos(prisma),
    // Estado da célula cidade × ofício (fase 13): mapa slug → estado, para a coluna do painel.
    prisma.celula.findMany({ where: { oficio: getOficioAtivo().slug }, select: { territorySlug: true, estado: true } }).catch(() => []),
  ]);
  const estadoCelula = new Map(celulas.map((c) => [c.territorySlug, c.estado]));
  // Textos dos alertas ativos (recalcula a avaliação só para o texto; leitura, sem efeitos).
  const avaliacao = await avaliarAlertas(prisma).catch(() => []);
  const textoAlerta = new Map(avaliacao.map(a => [a.chave, a.texto]));
  // Estado EFETIVO da cobrança: inclui a pausa dura pelo ambiente (COBRANCA_DISJUNTOR_PAUSADA), que o
  // estado persistido (SystemState) não reflete. Mesma regra do /api/internal/operations.
  const envPausa = process.env.COBRANCA_DISJUNTOR_PAUSADA === "true";
  const pausadoEfetivo = !!disjuntor?.pausado || envPausa;

  const cols: { k: keyof MetricasCidade; t: string; fmt?: (m: MetricasCidade) => string }[] = [
    { k: "calculos", t: "Cálculos" },
    { k: "ctaCliques", t: "CTA" },
    { k: "pedidos", t: "Pedidos" },
    { k: "consentidos", t: "Consentidos" },
    { k: "ofertas", t: "Ofertas" },
    { k: "aceites", t: "Aceites" },
    { k: "entregas", t: "Entregas" },
    { k: "receitaCentavos", t: "Receita", fmt: (m) => reaisDeCentavos(m.receitaCentavos) },
    { k: "atendimento", t: "Atend.", fmt: (m) => pct(m.atendimento) },
    { k: "medianaAceiteSeg", t: "Até aceite", fmt: (m) => tempo(m.medianaAceiteSeg) },
    { k: "ativos", t: "Ativos" },
    { k: "publicados", t: "Publicados" },
    { k: "fechamentos", t: "Fechamentos", fmt: (m) => `${m.fechamentosFechou}/${m.fechamentos}` },
    { k: "ticketMedioCentavos", t: "Ticket", fmt: (m) => m.ticketMedioCentavos != null ? reaisDeCentavos(m.ticketMedioCentavos) : "—" },
  ];
  const cell = (m: MetricasCidade, c: typeof cols[number]) => c.fmt ? c.fmt(m) : String(m[c.k] ?? 0);

  const th = "px-2 py-2 text-left text-xs font-semibold text-neutral-600 whitespace-nowrap";
  const td = "px-2 py-2 text-sm text-neutral-800 whitespace-nowrap";

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-neutral-900">Painel do operador</h1>
          <p className="text-sm text-neutral-600">Medição de verdade — funil por cidade. Sem telefone, nome ou CPF.</p>
        </div>
        <form action="/admin/painel/sair" method="post"><button className="text-sm font-semibold text-neutral-500 underline">Sair</button></form>
      </header>

      <nav className="flex gap-2">
        {JANELAS.map((d) => (
          <a key={d} href={`/admin/painel?dias=${d}`}
            className={`rounded-full border px-4 py-1.5 text-sm font-semibold ${d === dias ? "border-orange-600 bg-orange-600 text-white" : "border-neutral-300 bg-white text-neutral-700"}`}>
            {d} dias
          </a>
        ))}
      </nav>

      {/* Estado de travas e qualidade */}
      <section className="grid gap-3 sm:grid-cols-3">
        <div className={`rounded-xl border p-4 ${pausadoEfetivo ? "border-red-300 bg-red-50" : "border-green-300 bg-green-50"}`}>
          <p className="text-xs font-semibold uppercase text-neutral-500">Cobrança</p>
          <p className="mt-1 font-bold text-neutral-900">{pausadoEfetivo ? "PAUSADA" : "Ativa"}</p>
          {envPausa && <p className="text-xs text-neutral-600">pausa dura pelo ambiente (COBRANCA_DISJUNTOR_PAUSADA)</p>}
          {!envPausa && disjuntor?.pausado && disjuntor.por && <p className="text-xs text-neutral-600">por {disjuntor.por} em {disjuntor.em?.slice(0, 16)}</p>}
        </div>
        <div className={`rounded-xl border p-4 ${qualidade.suspenso ? "border-red-300 bg-red-50" : qualidade.qualidade?.qualidade === "YELLOW" ? "border-yellow-300 bg-yellow-50" : "border-green-300 bg-green-50"}`}>
          <p className="text-xs font-semibold uppercase text-neutral-500">Qualidade WhatsApp</p>
          <p className="mt-1 font-bold text-neutral-900">{qualidade.qualidade?.qualidade ?? "—"}{qualidade.suspenso ? " — não transacionais suspensas" : ""}</p>
          <p className="text-xs text-neutral-600">Tier: {qualidade.qualidade?.tier || "—"} · Status: {qualidade.qualidade?.status || "—"}{qualidade.disjuntorManual ? " · disjuntor manual ligado" : ""}</p>
        </div>
        <div className={`rounded-xl border p-4 ${ativos.length ? "border-red-300 bg-red-50" : "border-neutral-200 bg-white"}`}>
          <p className="text-xs font-semibold uppercase text-neutral-500">Alertas ativos</p>
          <p className="mt-1 font-bold text-neutral-900">{ativos.length}</p>
        </div>
      </section>

      {ativos.length > 0 && (
        <section className="rounded-xl border border-red-300 bg-red-50 p-4">
          <h2 className="font-bold text-red-900">Alertas</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-red-900">
            {ativos.map((k) => <li key={k}>{textoAlerta.get(k) ?? k}</li>)}
          </ul>
        </section>
      )}

      {qualidade.modelos.some((m) => ["PAUSED", "DISABLED", "REJECTED"].includes(m.status)) && (
        <section className="rounded-xl border border-yellow-300 bg-yellow-50 p-4">
          <h2 className="font-bold text-yellow-900">Modelos do WhatsApp com atenção</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-yellow-900">
            {qualidade.modelos.filter((m) => ["PAUSED", "DISABLED", "REJECTED"].includes(m.status)).map((m) => (
              <li key={m.name}>{m.name}: {m.status} ({m.category})</li>
            ))}
          </ul>
        </section>
      )}

      {/* Tabela por cidade */}
      <section className="overflow-x-auto rounded-xl border border-neutral-200 bg-white">
        <table className="min-w-full divide-y divide-neutral-200">
          <thead className="bg-neutral-50">
            <tr>
              <th className={th}>Cidade</th>
              <th className={th}>Estado</th>
              {cols.map((c) => <th key={c.k} className={th}>{c.t}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            <tr className="bg-orange-50 font-semibold">
              <td className={td}>Total</td>
              <td className={td}>—</td>
              {cols.map((c) => <td key={c.k} className={td}>{cell(resumo.total, c)}</td>)}
            </tr>
            {resumo.cidades.map((m) => (
              <tr key={m.cidade}>
                <td className={td}>{nomeCidade(m.cidade)}</td>
                <td className={td}>{estadoCelula.get(m.cidade) ?? "FECHADA"}</td>
                {cols.map((c) => <td key={c.k} className={td}>{cell(m, c)}</td>)}
              </tr>
            ))}
            {resumo.cidades.length === 0 && (
              <tr><td className={td} colSpan={cols.length + 2}>Sem eventos na janela.</td></tr>
            )}
          </tbody>
        </table>
      </section>
      <p className="text-xs text-neutral-500">
        Definições em docs/METRICAS.md. Atendimento = consentidos com contato entregue / consentidos. &ldquo;Até aceite&rdquo; = mediana do tempo
        entre a oferta paga enviada e o QUERO ESTE. Ativos = pedreiro verificado, com recebimento ligado e ≥1 ação em 30 dias.
      </p>
    </div>
  );
}
