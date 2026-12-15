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
import { dadosConviteDoLead, nomeServico } from "../../../lib/captacao";
import { textoConvite, linkWaMe, type DadosConvite } from "../../../lib/captacao/convite";
import { estadoRecrutamento } from "../../../lib/captacao/recrutamento";
import { extrasOperador } from "../../../lib/extras";
import { anunciosOperador } from "../../../lib/anuncios/operador";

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

  const [resumo, disjuntor, qualidade, ativos, celulas, candidatos, recrutamento, recrutCands, extras, anuncios] = await Promise.all([
    resumoPainel(prisma, dias),
    estadoDisjuntor(prisma),
    estadoQualidadeWhatsapp(prisma),
    alertasAtivos(prisma),
    // Estado da célula cidade × ofício (fase 13): mapa slug → estado, para a coluna do painel.
    prisma.celula.findMany({ where: { oficio: getOficioAtivo().slug }, select: { territorySlug: true, estado: true } }).catch(() => []),
    // Captação sob demanda (fase 15): candidatos locais ainda em aberto (sugerido/contatado). Ficam SEMPRE
    // visíveis aqui, mesmo quando a mensagem companheira ao operador foi recusada fora da janela de 24 h.
    // Fase 16: `telefone: { not: "" }` exclui candidatos já limpos (conteúdo do Google removido após 30
    // dias) ANTES do take — linhas limpas não ocupam vagas do top-300 nem escondem candidatos ativos.
    prisma.candidatoCaptacao.findMany({
      where: { status: { in: ["sugerido", "contatado"] }, telefone: { not: "" } },
      orderBy: { updatedAt: "desc" }, take: 300, include: { lead: true },
    }).catch(() => []),
    // Recrutamento automático (fase 17): estado (ligado/desligado + motivo), convites hoje / teto.
    estadoRecrutamento().catch(() => ({ ligado: false, motivo: "flag" as const, max: 0, hoje: 0 })),
    // Candidatos que passaram pelo recrutamento (status novos), para a visão por candidato. Linhas limpas
    // (sem conteúdo) ainda contam no status, mas sem nome: o rótulo cai para o código.
    prisma.candidatoCaptacao.findMany({
      where: { status: { in: ["convidado", "interessado", "saiu", "cadastrado"] } },
      orderBy: { updatedAt: "desc" }, take: 50, select: { codigo: true, nome: true, status: true, cidade: true, uf: true },
    }).catch(() => []),
    // Extras do profissional (fase 19): fila do selo, ativos, pendências de reembolso/revisão, receita do mês.
    extrasOperador().catch(() => ({ filaSelo: [], ativos: [], pendencias: [], receitaMesCentavos: 0 })),
    // Vitrine de anúncios (fase 20): estado, anunciantes por status, fila de criativos, recargas em revisão,
    // saldo em custódia, receita do mês e top campanhas.
    anunciosOperador().catch(() => null),
  ]);
  // Agrupa os candidatos por cidade × serviço (os mesmos profissionais servem a qualquer pedido da cidade).
  // O tamanho/faixa do convite vêm do pedido que disparou, só quando ele ainda está elegível — nunca um
  // porte defasado de um pedido já atendido/cancelado. O serviço aparece com o nome legível, nunca o slug.
  type CandidatoItem = (typeof candidatos)[number];
  const leadElegivel = (l: CandidatoItem["lead"]): boolean =>
    !!l && !!l.verifiedAt && !!l.consentAt && !["REVOKED", "EXPIRED", "DELIVERED", "REVIEW", "DUPLICATE"].includes(l.deliveryState);
  const gruposCaptacao = new Map<string, { dados: DadosConvite; convite: string; itens: CandidatoItem[] }>();
  for (const c of candidatos) {
    // Fase 16: candidato já limpo (conteúdo do Google removido após 30 dias) não tem telefone — não gera
    // link wa.me vazio nem aparece no painel. Fica só no banco como place_id/status/datas (dedup/memória).
    if (!c.telefone) continue;
    const chave = `${c.territorySlug}:${c.servico}`;
    if (!gruposCaptacao.has(chave)) {
      const doLead = leadElegivel(c.lead) ? dadosConviteDoLead(c.lead!) : null;
      const dados: DadosConvite = doLead ?? { servico: nomeServico(c.servico), cidade: c.cidade, uf: c.uf };
      gruposCaptacao.set(chave, { dados, convite: textoConvite(dados), itens: [] });
    }
    gruposCaptacao.get(chave)!.itens.push(c);
  }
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

  const th = "px-2 py-2 text-left text-xs font-semibold text-ink-soft whitespace-nowrap";
  const td = "px-2 py-2 text-sm text-ink whitespace-nowrap";

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-ink">Painel do operador</h1>
          <p className="text-sm text-ink-soft">Medição de verdade — funil por cidade. Sem telefone, nome ou CPF.</p>
        </div>
        <form action="/admin/painel/sair" method="post"><button className="text-sm font-semibold text-ink-soft underline">Sair</button></form>
      </header>

      <nav className="flex gap-2">
        {JANELAS.map((d) => (
          <a key={d} href={`/admin/painel?dias=${d}`}
            className={`rounded-full border px-4 py-1.5 text-sm font-semibold ${d === dias ? "border-accent bg-accent text-white" : "border-line bg-white text-ink-soft"}`}>
            {d} dias
          </a>
        ))}
      </nav>

      {/* Estado de travas e qualidade */}
      <section className="grid gap-3 sm:grid-cols-3">
        <div className={`rounded-xl border p-4 ${pausadoEfetivo ? "border-danger/40 bg-danger-soft" : "border-success/40 bg-success-soft"}`}>
          <p className="text-xs font-semibold uppercase text-ink-soft">Cobrança</p>
          <p className="mt-1 font-bold text-ink">{pausadoEfetivo ? "PAUSADA" : "Ativa"}</p>
          {envPausa && <p className="text-xs text-ink-soft">pausa dura pelo ambiente (COBRANCA_DISJUNTOR_PAUSADA)</p>}
          {!envPausa && disjuntor?.pausado && disjuntor.por && <p className="text-xs text-ink-soft">por {disjuntor.por} em {disjuntor.em?.slice(0, 16)}</p>}
        </div>
        <div className={`rounded-xl border p-4 ${qualidade.suspenso ? "border-danger/40 bg-danger-soft" : qualidade.qualidade?.qualidade === "YELLOW" ? "border-warning/40 bg-warning-soft" : "border-success/40 bg-success-soft"}`}>
          <p className="text-xs font-semibold uppercase text-ink-soft">Qualidade WhatsApp</p>
          <p className="mt-1 font-bold text-ink">{qualidade.qualidade?.qualidade ?? "—"}{qualidade.suspenso ? " — não transacionais suspensas" : ""}</p>
          <p className="text-xs text-ink-soft">Tier: {qualidade.qualidade?.tier || "—"} · Status: {qualidade.qualidade?.status || "—"}{qualidade.disjuntorManual ? " · disjuntor manual ligado" : ""}</p>
        </div>
        <div className={`rounded-xl border p-4 ${ativos.length ? "border-danger/40 bg-danger-soft" : "border-line bg-white"}`}>
          <p className="text-xs font-semibold uppercase text-ink-soft">Alertas ativos</p>
          <p className="mt-1 font-bold text-ink">{ativos.length}</p>
        </div>
      </section>

      {ativos.length > 0 && (
        <section className="rounded-xl border border-danger/40 bg-danger-soft p-4">
          <h2 className="font-bold text-danger">Alertas</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-danger">
            {ativos.map((k) => <li key={k}>{textoAlerta.get(k) ?? k}</li>)}
          </ul>
        </section>
      )}

      {qualidade.modelos.some((m) => ["PAUSED", "DISABLED", "REJECTED"].includes(m.status)) && (
        <section className="rounded-xl border border-warning/40 bg-warning-soft p-4">
          <h2 className="font-bold text-warning-dark">Modelos do WhatsApp com atenção</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-warning-dark">
            {qualidade.modelos.filter((m) => ["PAUSED", "DISABLED", "REJECTED"].includes(m.status)).map((m) => (
              <li key={m.name}>{m.name}: {m.status} ({m.category})</li>
            ))}
          </ul>
        </section>
      )}

      {gruposCaptacao.size > 0 && (
        <section className="rounded-xl border border-line bg-white p-4">
          <h2 className="font-bold text-ink">Captação — candidatos locais sugeridos</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Pedidos sem profissional na cidade. Você decide chamar — toque no link para abrir a conversa com a mensagem pronta.
            Esta lista não envia nada sozinha (o recrutamento automático, quando ligado, é separado — ver abaixo).
            Para marcar pelo WhatsApp: CONTATADO &lt;código&gt; ou RECUSOU &lt;código&gt;.
          </p>
          <div className="mt-3 space-y-4">
            {[...gruposCaptacao.values()].map((g, gi) => (
              <div key={gi} className="rounded-lg border border-line p-3">
                <p className="text-sm font-semibold text-ink">
                  {g.dados.servico} em {g.dados.cidade}/{g.dados.uf}
                  {g.dados.tamanho ? ` · ${g.dados.tamanho}` : ""}
                  {g.dados.faixaMinCentavos != null && g.dados.faixaMaxCentavos != null
                    ? ` · ${reaisDeCentavos(g.dados.faixaMinCentavos)}–${reaisDeCentavos(g.dados.faixaMaxCentavos)}`
                    : ""}
                </p>
                <ul className="mt-2 space-y-1 text-sm">
                  {g.itens.map((c) => (
                    <li key={c.codigo} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{c.nome}</span>
                      <span className="text-ink-soft">
                        {c.nota != null ? `nota ${c.nota.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}` : "sem nota"}
                        {c.avaliacoes > 0 ? ` (${c.avaliacoes})` : ""} · {c.status}
                      </span>
                      <code className="rounded bg-paper-deep px-1 text-xs text-ink-soft">{c.codigo}</code>
                      <a className="font-semibold text-accent underline" href={linkWaMe(c.telefone, g.convite)} target="_blank" rel="noreferrer">Abrir no WhatsApp</a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recrutamento automático (fase 17) */}
      <section className="rounded-xl border border-line bg-white p-4">
        <h2 className="font-bold text-ink">Recrutamento automático</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Convite ao candidato por um número SEPARADO do oficial, atrás de flag. O oficial nunca contata candidato.
        </p>
        <div className="mt-2 flex flex-wrap gap-4 text-sm">
          <span className={`font-bold ${recrutamento.ligado ? "text-success-dark" : "text-ink-soft"}`}>
            {recrutamento.ligado
              ? "Ligado"
              : recrutamento.motivo === "recrutamento_sem_numero"
                ? "Desligado — número de recrutamento ausente"
                : "Desligado — flag CAPTACAO_RECRUTAMENTO_HABILITADO"}
          </span>
          <span className="text-ink-soft">Convites hoje: <strong className="text-ink">{recrutamento.hoje}</strong> / {recrutamento.max}</span>
        </div>
        {recrutCands.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {recrutCands.map((c) => (
              <li key={c.codigo} className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{c.nome || `candidato ${c.codigo}`}</span>
                <span className="text-ink-soft">{c.cidade}/{c.uf} · {c.status}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Extras do profissional (fase 19) */}
      <section className="rounded-xl border border-line bg-white p-4">
        <h2 className="font-bold text-ink">Extras do profissional</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Receita de extras no mês: <strong className="text-ink">{reaisDeCentavos(extras.receitaMesCentavos)}</strong>. Destaque/prioridade/selo são compras opcionais por Pix avulso, sem renovação automática.
        </p>

        {extras.filaSelo.length > 0 ? (
          <div className="mt-3">
            <h3 className="text-sm font-semibold text-ink">Fila do selo (identidade a conferir)</h3>
            <p className="text-xs text-ink-soft">Confira pela conversa (wa.me). O sistema não recebe nem guarda foto de documento. Para decidir: APROVAR SELO &lt;código&gt; ou RECUSAR SELO &lt;código&gt;.</p>
            <ul className="mt-2 space-y-1 text-sm">
              {extras.filaSelo.map((s) => (
                <li key={s.codigo} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{s.nome}</span>
                  <span className="text-ink-soft">{s.cidade} · doc {s.doc}</span>
                  <code className="rounded bg-paper-deep px-1 text-xs text-ink-soft">{s.codigo}</code>
                  <a className="font-semibold text-accent underline" href={s.wa} target="_blank" rel="noreferrer">Abrir no WhatsApp</a>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="mt-3 text-sm text-ink-soft">Nenhum selo aguardando conferência.</p>
        )}

        {extras.pendencias.length > 0 && (
          <div className="mt-3 rounded-lg border border-warning/40 bg-warning-soft p-3">
            <h3 className="text-sm font-semibold text-warning-dark">Pendências (reembolso manual / conferência)</h3>
            <ul className="mt-1 space-y-1 text-sm text-warning-dark">
              {extras.pendencias.map((p, i) => (
                <li key={i}>{p.label} — {p.nome} ({p.cidade}) · {p.estado === "REEMBOLSO_PENDENTE" ? "reembolsar no Asaas" : "conferir"}{p.ref ? ` · Pix ${p.ref}` : p.codigo ? ` · ${p.codigo}` : ""}</li>
              ))}
            </ul>
          </div>
        )}

        {extras.ativos.length > 0 && (
          <div className="mt-3">
            <h3 className="text-sm font-semibold text-ink">Extras ativos ({extras.ativos.length})</h3>
            <ul className="mt-1 space-y-0.5 text-sm text-ink-soft">
              {extras.ativos.slice(0, 50).map((a, i) => (
                <li key={i}>{a.label} — {a.nome} ({a.cidade}){a.fim ? ` · até ${a.fim}` : ""}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Vitrine de anúncios (fase 20) */}
      {anuncios && (
        <section className="rounded-xl border border-line bg-white p-4">
          <h2 className="font-bold text-ink">Anúncios</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Estado: <strong className="text-ink">{anuncios.estado.habilitado ? "ligado" : "desligado"}</strong> ({anuncios.estado.motivo}). Cobrança de recarga: {anuncios.estado.cobrancaHabilitada ? "ligada" : "desligada"}.
            Saldo em custódia: <strong className="text-ink">{reaisDeCentavos(anuncios.saldoCustodiaCentavos)}</strong>. Receita do mês (débitos): <strong className="text-ink">{reaisDeCentavos(anuncios.receitaMesCentavos)}</strong>.
          </p>
          <p className="mt-1 text-sm text-ink-soft">
            Anunciantes: {anuncios.porStatus.map((s) => `${s.total} ${s.status}`).join(" · ") || "nenhum"}.
          </p>
          {anuncios.cnpjPendentes.length > 0 && (
            <p className="mt-1 text-sm text-warning-dark">CNPJ a conferir manualmente (consulta falhou): {anuncios.cnpjPendentes.join(", ")}.</p>
          )}

          {anuncios.filaCriativos.length > 0 ? (
            <div className="mt-3">
              <h3 className="text-sm font-semibold text-ink">Criativos para moderar ({anuncios.filaCriativos.length})</h3>
              <ul className="mt-2 space-y-2 text-sm">
                {anuncios.filaCriativos.map((c) => (
                  <li key={c.criativoId} className="rounded-lg border border-line p-2">
                    <p><strong className="text-ink">{c.titulo}</strong> — {c.texto} <span className="text-ink-soft">(anunciante {c.anunciante})</span></p>
                    {c.temLogo && <p className="mt-1"><a className="text-accent underline" href={`/admin/painel/anuncios/logo/${c.criativoId}`} target="_blank" rel="noreferrer">Ver logo para conferir</a></p>}
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <form method="post" action="/admin/painel/anuncios" className="inline">
                        <input type="hidden" name="acao" value="aprovar-criativo" />
                        <input type="hidden" name="criativoId" value={c.criativoId} />
                        <button className="rounded border border-success/40 px-2 py-1 text-xs text-success-dark">Aprovar</button>
                      </form>
                      <form method="post" action="/admin/painel/anuncios" className="inline flex items-center gap-1">
                        <input type="hidden" name="acao" value="reprovar-criativo" />
                        <input type="hidden" name="criativoId" value={c.criativoId} />
                        <input name="motivo" placeholder="motivo" className="rounded border border-line px-1 text-xs" />
                        <button className="rounded border border-warning/40 px-2 py-1 text-xs text-warning-dark">Reprovar</button>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : <p className="mt-3 text-sm text-ink-soft">Nenhum criativo aguardando moderação.</p>}

          {anuncios.recargasRevisao.length > 0 && (
            <div className="mt-3 rounded-lg border border-warning/40 bg-warning-soft p-3">
              <h3 className="text-sm font-semibold text-warning-dark">Recargas em revisão (conferir no Asaas)</h3>
              <ul className="mt-1 space-y-1 text-sm text-warning-dark">
                {anuncios.recargasRevisao.map((r, i) => <li key={i}>Anunciante {r.anunciante} · {reaisDeCentavos(r.valorCentavos)} · {r.criadaEm}</li>)}
              </ul>
            </div>
          )}

          {anuncios.topCampanhas.length > 0 && (
            <div className="mt-3">
              <h3 className="text-sm font-semibold text-ink">Top campanhas por gasto (30 d)</h3>
              <ul className="mt-1 space-y-0.5 text-sm text-ink-soft">
                {anuncios.topCampanhas.map((t) => <li key={t.codigo}>{t.codigo} · {t.tipo} · anunciante {t.anunciante} · {reaisDeCentavos(t.gastoCentavos)}</li>)}
              </ul>
            </div>
          )}
          <div className="mt-3 rounded-lg border border-line p-3">
            <h3 className="text-sm font-semibold text-ink">Gestão de anunciante (por código)</h3>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <form method="post" action="/admin/painel/anuncios" className="flex flex-wrap items-center gap-1 text-sm">
                <input type="hidden" name="acao" value="suspender" />
                <input name="codigo" placeholder="código" required className="rounded border border-line px-1" />
                <button className="rounded border border-warning/40 px-2 py-1 text-xs text-warning-dark">Suspender</button>
              </form>
              <form method="post" action="/admin/painel/anuncios" className="flex flex-wrap items-center gap-1 text-sm">
                <input type="hidden" name="acao" value="reativar" />
                <input name="codigo" placeholder="código" required className="rounded border border-line px-1" />
                <button className="rounded border border-success/40 px-2 py-1 text-xs text-success-dark">Reativar</button>
              </form>
              <form method="post" action="/admin/painel/anuncios" className="flex flex-wrap items-center gap-1 text-sm">
                <input type="hidden" name="acao" value="devolver" />
                <input type="hidden" name="ref" value={crypto.randomUUID()} />
                <input name="codigo" placeholder="código" required className="rounded border border-line px-1 w-20" />
                <input name="valorReais" type="number" step="0.01" placeholder="R$" required className="rounded border border-line px-1 w-20" />
                <input name="motivo" placeholder="motivo" className="rounded border border-line px-1" />
                <button className="rounded border border-ink/20 px-2 py-1 text-xs">Devolver saldo</button>
              </form>
              <form method="post" action="/admin/painel/anuncios" className="flex flex-wrap items-center gap-1 text-sm">
                <input type="hidden" name="acao" value="ajustar" />
                <input type="hidden" name="ref" value={crypto.randomUUID()} />
                <input name="codigo" placeholder="código" required className="rounded border border-line px-1 w-20" />
                <input name="valorReais" type="number" step="0.01" placeholder="±R$" required className="rounded border border-line px-1 w-20" />
                <input name="motivo" placeholder="motivo" className="rounded border border-line px-1" />
                <button className="rounded border border-ink/20 px-2 py-1 text-xs">Ajustar saldo</button>
              </form>
            </div>
            <p className="mt-1 text-xs text-ink-soft">Suspender pausa todas as campanhas. Devolução/ajuste lançam no livro-razão (idempotente por referência). Ver docs/ANUNCIOS.md.</p>
          </div>
        </section>
      )}

      {/* Tabela por cidade */}
      <section className="overflow-x-auto rounded-xl border border-line bg-white">
        <table className="min-w-full divide-y divide-neutral-200">
          <thead className="bg-paper-deep">
            <tr>
              <th className={th}>Cidade</th>
              <th className={th}>Estado</th>
              {cols.map((c) => <th key={c.k} className={th}>{c.t}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            <tr className="bg-accent-soft font-semibold">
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
      <p className="text-xs text-ink-soft">
        Definições em docs/METRICAS.md. Atendimento = consentidos com contato entregue / consentidos. &ldquo;Até aceite&rdquo; = mediana do tempo
        entre a oferta paga enviada e o QUERO ESTE. Ativos = pedreiro verificado, com recebimento ligado e ≥1 ação em 30 dias.
      </p>
    </div>
  );
}
