import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { prisma } from "../../../lib/db";
import { reaisDeCentavos } from "../../../lib/proposta";
import { sessaoAnunciante, COOKIE_SESSAO } from "../../../lib/anuncios/sessao";
import { saldoReal } from "../../../lib/anuncios/saldo";
import { adsRecargaMinCentavos, adsRecargaMaxCentavos, adsCpcMinCentavos, adsOrcamentoDiarioMinCentavos, adsHabilitado, PORTES } from "../../../lib/anuncios/config";
import { CHAMADAS } from "../../../lib/anuncios/politica";
import { relatorioAnunciante } from "../../../lib/anuncios/relatorios";
import { vagasPatrocinioLocal } from "../../../lib/anuncios/campanhas";
import { listarChaves } from "../../../lib/anuncios/chaves";
import { propostasPendentes } from "../../../lib/anuncios/propostas";
import { adsApiHabilitada } from "../../../lib/anuncios/config";

export const metadata: Metadata = { title: "Painel do anunciante — PedreirosBR", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const campo = "mt-1 block w-full rounded-lg border border-ink/20 p-2.5";

export default async function PainelAnunciante({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const cookieStore = await cookies();
  const sessao = await sessaoAnunciante(cookieStore.get(COOKIE_SESSAO)?.value);
  if (!sessao) notFound();
  if (!adsHabilitado()) {
    return (
      <article className="mx-auto max-w-xl space-y-4 py-12 text-ink-soft">
        <h1 className="font-display text-2xl font-bold text-ink">Em breve</h1>
        <p>O autoatendimento de anúncios está temporariamente indisponível. Seus dados e saldo estão preservados.</p>
      </article>
    );
  }
  const { msg } = await searchParams;
  const [anunciante, saldo, criativos, campanhas, lancamentos, recargas, relatorio, chaves, propostas] = await Promise.all([
    prisma.anunciante.findUnique({ where: { id: sessao.anuncianteId } }),
    saldoReal(sessao.anuncianteId),
    prisma.anuncioCriativo.findMany({ where: { anuncianteId: sessao.anuncianteId }, orderBy: { createdAt: "desc" } }),
    prisma.anuncioCampanha.findMany({ where: { anuncianteId: sessao.anuncianteId }, include: { criativo: true }, orderBy: { createdAt: "desc" } }),
    prisma.anuncioLancamento.findMany({ where: { anuncianteId: sessao.anuncianteId }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.anuncioRecarga.findMany({ where: { anuncianteId: sessao.anuncianteId }, orderBy: { criadaEm: "desc" }, take: 10 }),
    relatorioAnunciante(sessao.anuncianteId, 30),
    listarChaves(sessao.anuncianteId),
    propostasPendentes(sessao.anuncianteId),
  ]);
  const apiLigada = adsApiHabilitada();
  if (!anunciante) notFound();
  const csrf = sessao.csrf;
  // Vagas restantes de patrocínio local por cidade das campanhas locais do anunciante.
  const cidadesLocais = [...new Set(campanhas.filter((c) => c.tipo === "PATROCINIO_LOCAL" && c.cidadeSlug).map((c) => c.cidadeSlug as string))];
  const vagasPares = await Promise.all(cidadesLocais.map(async (s) => [s, await vagasPatrocinioLocal(s)] as const));
  const vagas: Record<string, { max: number; usadas: number; restantes: number }> = Object.fromEntries(vagasPares);
  const aprovados = criativos.filter((c) => c.status === "APROVADO");

  return (
    <article className="mx-auto max-w-3xl space-y-6 py-10 text-ink-soft">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink">{anunciante.nomeExibicao}</h1>
          <p className="text-sm">Código {anunciante.codigo} · {anunciante.status === "ATIVO" ? "conta ativa" : anunciante.status === "SUSPENSO" ? "conta suspensa" : "aguardando verificação"}</p>
        </div>
        <form method="post" action="/anuncie/painel/sair"><input type="hidden" name="csrf" value={sessao.csrf} /><button className="rounded-lg border border-ink/20 px-3 py-2 text-sm">Sair</button></form>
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
        <ul className="mt-2 space-y-2 text-sm">
          {criativos.map((c) => (
            <li key={c.id} className="border-b border-ink/5 pb-2">
              <span>{c.titulo} — <strong>{c.status}</strong>{c.motivo ? ` (${c.motivo})` : ""}</span>
              <details className="mt-1">
                <summary className="cursor-pointer text-xs text-accent-dark">Editar (volta à moderação)</summary>
                <form method="post" action="/anuncie/painel/acao" encType="multipart/form-data" className="mt-2 space-y-2">
                  <input type="hidden" name="csrf" value={csrf} />
                  <input type="hidden" name="acao" value="editar-criativo" />
                  <input type="hidden" name="criativoId" value={c.id} />
                  <input name="titulo" defaultValue={c.titulo} maxLength={40} required className={campo} />
                  <input name="texto" defaultValue={c.texto} maxLength={90} required className={campo} />
                  <select name="chamada" defaultValue={c.chamada} required className={campo}>{CHAMADAS.map((ch) => <option key={ch} value={ch}>{ch}</option>)}</select>
                  <select name="destinoTipo" defaultValue={c.destinoTipo} required className={campo}><option value="site">Site (https)</option><option value="whatsapp">WhatsApp (wa.me/55...)</option></select>
                  <input name="destinoUrl" defaultValue={c.destinoUrl} required className={campo} />
                  <input name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="text-sm" />
                  <button className="rounded-lg border border-ink/20 px-3 py-1 text-xs">Salvar e remoderar</button>
                </form>
              </details>
            </li>
          ))}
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
            <li key={c.id} className="border-b border-ink/5 py-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{c.nome} · {c.tipo} · <strong>{c.status}</strong>{c.tipo === "PATROCINIO_LOCAL" && c.cidadeSlug && vagas[c.cidadeSlug] ? ` · vagas na cidade: ${vagas[c.cidadeSlug].restantes}/${vagas[c.cidadeSlug].max}` : ""}</span>
                <span className="flex gap-1">
                  {["RASCUNHO", "PAUSADA", "SEM_SALDO"].includes(c.status) && <AcaoBtn csrf={csrf} acao="ativar" campanhaId={c.id} label="Ativar" />}
                  {["ATIVA", "SEM_SALDO"].includes(c.status) && <AcaoBtn csrf={csrf} acao="pausar" campanhaId={c.id} label="Pausar" />}
                  {c.status !== "ENCERRADA" && <AcaoBtn csrf={csrf} acao="encerrar" campanhaId={c.id} label="Encerrar" />}
                </span>
              </div>
              {c.tipo === "CPC" && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-accent-dark">Editar lance/orçamento/segmentação</summary>
                  <form method="post" action="/anuncie/painel/acao" className="mt-2 grid gap-1 sm:grid-cols-2">
                    <input type="hidden" name="csrf" value={csrf} />
                    <input type="hidden" name="acao" value="editar-campanha" />
                    <input type="hidden" name="campanhaId" value={c.id} />
                    <input name="lanceCentavos" type="number" defaultValue={c.lanceCentavos ?? undefined} placeholder="Lance (centavos)" className="rounded border border-ink/20 px-1" />
                    <input name="orcamentoDiarioCentavos" type="number" defaultValue={c.orcamentoDiarioCentavos ?? undefined} placeholder="Orçamento diário (centavos)" className="rounded border border-ink/20 px-1" />
                    <input name="posicoes" defaultValue={c.posicoes.join(",")} placeholder="posições" className="rounded border border-ink/20 px-1" />
                    <input name="servicos" defaultValue={c.servicos.join(",")} placeholder="serviços" className="rounded border border-ink/20 px-1" />
                    <button className="rounded-lg border border-ink/20 px-2 py-1 text-xs">Salvar</button>
                  </form>
                </details>
              )}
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
            <input name="posicoes" placeholder="Posições (ex.: materiais,cidade,pedido_confirmado)" required className={campo} defaultValue="materiais,cidade" />
            <input name="cidadeSlug" placeholder="Cidade (slug, ex.: osasco-sp) — local, ou CPC cidade/raio" className={campo} />
            <input name="servicos" placeholder="Serviços (slugs, vírgula) — obrigatório 1 em categoria" className={campo} />
            <fieldset className="rounded-lg border border-ink/10 p-2">
              <legend className="px-1 text-xs text-ink-soft">Segmentação do CPC</legend>
              <select name="geoTipo" defaultValue="BRASIL" className={campo}>
                <option value="BRASIL">Brasil todo</option>
                <option value="UF">Por estado (UF)</option>
                <option value="CIDADE">Por cidade</option>
                <option value="RAIO">Por raio (km) da cidade</option>
              </select>
              <input name="uf" placeholder="UF (ex.: SP) — se geo = UF" maxLength={2} className={campo} />
              <input name="raioKm" type="number" min={0} max={100} placeholder="Raio em km (0–100) — se geo = RAIO" className={campo} />
              <input name="portes" placeholder="Portes (pequeno,medio,grande) — vazio = todos" className={campo} />
              <p className="text-xs text-ink-soft">Portes válidos: {PORTES.join(", ")}. Só valem na posição materiais.</p>
            </fieldset>
            <input name="lanceCentavos" type="number" placeholder={`Lance em centavos (CPC, ≥ ${adsCpcMinCentavos()})`} className={campo} />
            <input name="orcamentoDiarioCentavos" type="number" placeholder={`Orçamento diário em centavos (CPC, ≥ ${adsOrcamentoDiarioMinCentavos()})`} className={campo} />
            <button className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-white">Criar campanha (rascunho)</button>
          </form>
        )}
        <p className="mt-2 text-xs text-ink-soft">Ativar um patrocínio debita o mês do saldo e mostra o preço, o período e a estimativa antes de confirmar. Encerrar não devolve o mês corrente.</p>
      </section>

      {propostas.length > 0 && (
        <section className="rounded-xl border border-warning bg-warning-soft p-4">
          <h2 className="text-lg font-semibold text-ink">Confirmações pendentes</h2>
          <p className="mt-1 text-sm">Um agente de IA propôs operações que passam do teto de gasto diário da chave. Nada foi aplicado até você confirmar.</p>
          <ul className="mt-2 space-y-2 text-sm">
            {propostas.map((p) => (
              <li key={p.id} className="border-b border-ink/10 pb-2">
                <p>{p.resumo}</p>
                <p className="text-xs text-ink-soft">Expira em {p.expiraEm.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.</p>
                <span className="mt-1 flex gap-1">
                  <PropostaBtn csrf={csrf} acao="aceitar-proposta" propostaId={p.id} label="Aceitar e aplicar" />
                  <PropostaBtn csrf={csrf} acao="recusar-proposta" propostaId={p.id} label="Recusar" />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rounded-xl border border-ink/10 bg-white p-4">
        <h2 className="text-lg font-semibold text-ink">API e agentes de IA</h2>
        <p className="mt-1 text-sm">Crie uma chave de API para o seu agente de IA (Claude, ChatGPT, Cursor e outros clientes MCP) administrar campanhas com as <strong>mesmas regras, moderação, preços e limites</strong> deste painel. Cada chave tem um teto de gasto diário: operações que passam do teto viram uma confirmação para você aprovar aqui. {apiLigada ? "A API e o MCP estão ligados." : "A API e o MCP ainda não estão ligados publicamente — você já pode criar chaves."}</p>
        <ul className="mt-2 space-y-1 text-sm">
          {chaves.length === 0 && <li>Nenhuma chave ainda.</li>}
          {chaves.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-ink/5 py-1">
              <span><code>{k.prefixo}…</code> · {k.nome} · escopo {k.escopos.join(", ")} · teto {reaisDeCentavos(k.tetoGastoDiarioCentavos)}/dia · {k.ativa ? "ativa" : "revogada"}{k.ultimoUsoEm ? ` · último uso ${k.ultimoUsoEm.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}</span>
              {k.ativa && (
                <form method="post" action="/anuncie/painel/acao" className="inline">
                  <input type="hidden" name="csrf" value={csrf} />
                  <input type="hidden" name="acao" value="revogar-chave" />
                  <input type="hidden" name="chaveId" value={k.id} />
                  <button className="rounded-lg border border-ink/20 px-2 py-1 text-xs">Revogar</button>
                </form>
              )}
            </li>
          ))}
        </ul>
        <form method="post" action="/anuncie/painel/acao" className="mt-3 flex flex-wrap items-end gap-2">
          <input type="hidden" name="csrf" value={csrf} />
          <input type="hidden" name="acao" value="criar-chave" />
          <label className="text-sm">Nome<input name="nome" maxLength={80} required className={campo} placeholder="Agente de campanhas" /></label>
          <label className="text-sm">Escopo
            <select name="escopo" className={campo} defaultValue="leitura">
              <option value="leitura">Leitura (ver)</option>
              <option value="gestao">Gestão (criar/alterar/recarregar)</option>
            </select>
          </label>
          <label className="text-sm">Teto de gasto diário (R$)<input name="tetoReais" type="number" min={0} step="1" required className={campo} defaultValue={100} /></label>
          <button className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-white">Criar chave</button>
        </form>
        <p className="mt-1 text-xs text-ink-soft">Até 5 chaves ativas. O segredo é mostrado uma única vez na criação. A recarga pela API só cria a cobrança Pix — quem paga é você.</p>
      </section>

      <section className="rounded-xl border border-ink/10 bg-white p-4">
        <h2 className="text-lg font-semibold text-ink">Relatório ({relatorio.dias} dias)</h2>
        <p className="mt-1 text-sm">Impressões {relatorio.totalImpressoes} · cliques {relatorio.totalCliques} · contatos {relatorio.totalContatos} · gasto {reaisDeCentavos(relatorio.totalGastoCentavos)}.</p>
        {relatorio.linhas.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-xs text-ink-soft">
            {relatorio.linhas.slice(0, 20).map((l, i) => (
              <li key={i}>{l.campanhaNome || l.campanhaCodigo} · {l.posicao}{l.cidadeSlug ? ` · ${l.cidadeSlug}` : ""} — {l.impressoes} imp, {l.cliques} cli ({(l.ctr * 100).toFixed(1)}% CTR), {l.contatos} cont, {reaisDeCentavos(l.gastoCentavos)} (CPC {reaisDeCentavos(l.cpcMedioCentavos)})</li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs"><a className="underline" href="/anuncie/painel/relatorio">Baixar CSV (90 dias)</a></p>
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

function PropostaBtn({ csrf, acao, propostaId, label }: { csrf: string; acao: string; propostaId: string; label: string }) {
  return (
    <form method="post" action="/anuncie/painel/acao" className="inline">
      <input type="hidden" name="csrf" value={csrf} />
      <input type="hidden" name="acao" value={acao} />
      <input type="hidden" name="propostaId" value={propostaId} />
      <button className="rounded-lg border border-ink/20 px-2 py-1 text-xs">{label}</button>
    </form>
  );
}
