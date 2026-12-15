import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { prisma } from "../../../lib/db";
import { reaisDeCentavos } from "../../../lib/proposta";
import { sessaoAnunciante, COOKIE_SESSAO } from "../../../lib/anuncios/sessao";
import { saldoReal } from "../../../lib/anuncios/saldo";
import { adsRecargaMinCentavos, adsRecargaMaxCentavos, adsCpcMinCentavos, adsOrcamentoDiarioMinCentavos } from "../../../lib/anuncios/config";
import { CHAMADAS } from "../../../lib/anuncios/politica";

export const metadata: Metadata = { title: "Painel do anunciante — PedreirosBR", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const campo = "mt-1 block w-full rounded-lg border border-ink/20 p-2.5";

export default async function PainelAnunciante({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const cookieStore = await cookies();
  const sessao = await sessaoAnunciante(cookieStore.get(COOKIE_SESSAO)?.value);
  if (!sessao) notFound();
  const { msg } = await searchParams;
  const [anunciante, saldo, criativos, campanhas, lancamentos, recargas] = await Promise.all([
    prisma.anunciante.findUnique({ where: { id: sessao.anuncianteId } }),
    saldoReal(sessao.anuncianteId),
    prisma.anuncioCriativo.findMany({ where: { anuncianteId: sessao.anuncianteId }, orderBy: { createdAt: "desc" } }),
    prisma.anuncioCampanha.findMany({ where: { anuncianteId: sessao.anuncianteId }, include: { criativo: true }, orderBy: { createdAt: "desc" } }),
    prisma.anuncioLancamento.findMany({ where: { anuncianteId: sessao.anuncianteId }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.anuncioRecarga.findMany({ where: { anuncianteId: sessao.anuncianteId }, orderBy: { criadaEm: "desc" }, take: 10 }),
  ]);
  if (!anunciante) notFound();
  const csrf = sessao.csrf;
  const aprovados = criativos.filter((c) => c.status === "APROVADO");

  return (
    <article className="mx-auto max-w-3xl space-y-6 py-10 text-ink-soft">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">{anunciante.nomeExibicao}</h1>
          <p className="text-sm">Código {anunciante.codigo} · {anunciante.status === "ATIVO" ? "conta ativa" : anunciante.status === "SUSPENSO" ? "conta suspensa" : "aguardando verificação"}</p>
        </div>
        <form method="post" action="/anuncie/painel/sair"><button className="rounded-lg border border-ink/20 px-3 py-2 text-sm">Sair</button></form>
      </header>

      {msg && <p className="rounded-xl bg-warning-soft p-3 text-sm text-warning-dark">{msg}</p>}

      <section className="rounded-xl border border-ink/10 bg-white p-4">
        <h2 className="text-lg font-semibold text-ink">Saldo: {reaisDeCentavos(saldo)}</h2>
        <form method="post" action="/anuncie/painel/acao" className="mt-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="acao" value="recarga" />
          <label className="text-sm">Adicionar saldo (R$)
            <input name="valorReais" type="number" min={adsRecargaMinCentavos() / 100} max={adsRecargaMaxCentavos() / 100} step="1" required className={campo} />
          </label>
          <button className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-white">Adicionar saldo (Pix)</button>
        </form>
        <p className="mt-1 text-xs">De {reaisDeCentavos(adsRecargaMinCentavos())} a {reaisDeCentavos(adsRecargaMaxCentavos())} por recarga. Pré-pago, sem fidelidade; o saldo não expira.</p>
      </section>

      <section className="rounded-xl border border-ink/10 bg-white p-4">
        <h2 className="text-lg font-semibold text-ink">Extrato</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {lancamentos.length === 0 && <li>Sem lançamentos ainda.</li>}
          {lancamentos.map((l) => (
            <li key={l.id} className="flex justify-between border-b border-ink/5 py-1">
              <span>{l.createdAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} · {l.tipo}</span>
              <span className={l.valorCentavos >= 0 ? "text-success" : "text-ink"}>{l.valorCentavos >= 0 ? "+" : "−"}{reaisDeCentavos(Math.abs(l.valorCentavos))}</span>
            </li>
          ))}
        </ul>
        {recargas.length > 0 && (
          <ul className="mt-3 space-y-1 text-xs">
            {recargas.map((r) => (
              <li key={r.id}>Recarga {reaisDeCentavos(r.valorCentavos)} · {r.estado}{r.invoiceUrl && r.estado === "EMITIDA" ? <> · <a className="underline" href={r.invoiceUrl} target="_blank" rel="noopener noreferrer">pagar</a></> : null}</li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs"><a className="underline" href="/anuncie/painel/relatorio">Baixar relatório (CSV)</a></p>
      </section>

      <section className="rounded-xl border border-ink/10 bg-white p-4">
        <h2 className="text-lg font-semibold text-ink">Criativos</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {criativos.map((c) => <li key={c.id}>{c.titulo} — <strong>{c.status}</strong>{c.motivo ? ` (${c.motivo})` : ""}</li>)}
          {criativos.length === 0 && <li>Nenhum criativo ainda.</li>}
        </ul>
        <form method="post" action="/anuncie/painel/acao" encType="multipart/form-data" className="mt-3 space-y-2">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="acao" value="criar-criativo" />
          <input name="titulo" placeholder="Título (até 40)" maxLength={40} required className={campo} />
          <input name="texto" placeholder="Texto (até 90)" maxLength={90} required className={campo} />
          <select name="chamada" required className={campo}>{CHAMADAS.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          <select name="destinoTipo" required className={campo}><option value="site">Site (https)</option><option value="whatsapp">WhatsApp (wa.me/55...)</option></select>
          <input name="destinoUrl" placeholder="https://sualoja.com.br ou https://wa.me/5511999999999" required className={campo} />
          <input name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="text-sm" />
          <button className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-white">Criar criativo</button>
        </form>
      </section>

      <section className="rounded-xl border border-ink/10 bg-white p-4">
        <h2 className="text-lg font-semibold text-ink">Campanhas</h2>
        <ul className="mt-2 space-y-2 text-sm">
          {campanhas.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/5 py-1">
              <span>{c.nome} · {c.tipo} · <strong>{c.status}</strong></span>
              <span className="flex gap-1">
                {["RASCUNHO", "PAUSADA", "SEM_SALDO"].includes(c.status) && <AcaoBtn csrf={csrf} acao="ativar" campanhaId={c.id} label="Ativar" />}
                {["ATIVA", "SEM_SALDO"].includes(c.status) && <AcaoBtn csrf={csrf} acao="pausar" campanhaId={c.id} label="Pausar" />}
                {c.status !== "ENCERRADA" && <AcaoBtn csrf={csrf} acao="encerrar" campanhaId={c.id} label="Encerrar" />}
              </span>
            </li>
          ))}
          {campanhas.length === 0 && <li>Nenhuma campanha ainda.</li>}
        </ul>
        {aprovados.length === 0 ? (
          <p className="mt-3 text-sm">Crie e aprove um criativo para montar uma campanha.</p>
        ) : (
          <form method="post" action="/anuncie/painel/acao" className="mt-3 space-y-2">
            <input type="hidden" name="csrf" value={csrf} />
            <input type="hidden" name="acao" value="criar-campanha" />
            <input name="nome" placeholder="Nome da campanha" required className={campo} />
            <select name="criativoId" required className={campo}>{aprovados.map((c) => <option key={c.id} value={c.id}>{c.titulo}</option>)}</select>
            <select name="tipo" required className={campo}>
              <option value="PATROCINIO_LOCAL">Patrocínio local (cidade)</option>
              <option value="PATROCINIO_CATEGORIA">Patrocínio de categoria (serviço)</option>
              <option value="CPC">Desempenho (CPC)</option>
            </select>
            <input name="posicoes" placeholder="Posições (ex.: materiais,cidade)" required className={campo} defaultValue="materiais,cidade" />
            <input name="cidadeSlug" placeholder="Cidade (slug, ex.: osasco-sp) — local/raio/cidade" className={campo} />
            <input name="servicos" placeholder="Serviços (slugs, vírgula) — obrigatório 1 em categoria" className={campo} />
            <input name="lanceCentavos" type="number" placeholder={`Lance em centavos (CPC, ≥ ${adsCpcMinCentavos()})`} className={campo} />
            <input name="orcamentoDiarioCentavos" type="number" placeholder={`Orçamento diário em centavos (CPC, ≥ ${adsOrcamentoDiarioMinCentavos()})`} className={campo} />
            <button className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-white">Criar campanha (rascunho)</button>
          </form>
        )}
      </section>
    </article>
  );
}

function AcaoBtn({ csrf, acao, campanhaId, label }: { csrf: string; acao: string; campanhaId: string; label: string }) {
  return (
    <form method="post" action="/anuncie/painel/acao" className="inline">
      <input type="hidden" name="csrf" value={csrf} />
      <input type="hidden" name="acao" value={acao} />
      <input type="hidden" name="campanhaId" value={campanhaId} />
      <button className="rounded-lg border border-ink/20 px-2 py-1 text-xs">{label}</button>
    </form>
  );
}
