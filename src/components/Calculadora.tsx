"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ServicoCalc } from "../oficios/types";
import type { UFData } from "../lib/data/ufs";
import type { CidadeData } from "../lib/data/cidades";
import type { ResultadoCalc } from "../lib/calc/engines";
import { calcularServico, erroDeMedidas, resumoDoResultado, type ValoresCalc } from "../lib/calc/servico";
import { WhatsappCapture } from "./WhatsappCapture";
import { brlFmt } from "../lib/format";
import type { ConfigMonetizacao } from "../lib/monetizacao/config";
import { materiaisDoServico } from "../lib/monetizacao/materiais";
import { temKitDeMateriais } from "../lib/conteudo/kits";
import { MateriaisParaObra } from "./MateriaisParaObra";
import AnuncioNativo from "./AnuncioNativo";
import { registrarTrafego, registrarEventoFunil } from "../lib/monetizacao/cliente";


const inputCls =
  "mt-1.5 w-full rounded-xl border border-ink/15 bg-paper px-4 py-2.5 text-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20";
const labelCls = "block text-sm font-semibold text-ink";

interface Props {
  servico: ServicoCalc;
  ufs: UFData[];
  cidades: CidadeData[];
  ufInicial?: string;
  cidadeInicial?: string;
  /** links de afiliado (vazio/ausente = bloco não aparece) */
  afiliados?: ConfigMonetizacao["afiliados"];
}

export function Calculadora({ servico, ufs, cidades, ufInicial, cidadeInicial, afiliados }: Props) {
  const [valores, setValores] = useState<Record<string, number | string>>(() => {
    const init: Record<string, number | string> = {};
    for (const c of servico.campos) init[c.id] = c.padrao ?? (c.tipo === "numero" ? 1 : "");
    return init;
  });
  const [ufSel, setUfSel] = useState(ufInicial ?? "SP");
  const [cidadeSel, setCidadeSel] = useState(cidadeInicial ?? "");
  const [resultado, setResultado] = useState<ResultadoCalc | null>(null);
  const [calculando, setCalculando] = useState(false);
  const [erro, setErro] = useState("");
  // CTA "Pedir orçamento a um pedreiro com este cálculo" (fase 7): abre o pedido JÁ PREENCHIDO (serviço,
  // medidas, cidade se conhecida) e só pede WhatsApp + cidade (se faltar) + o aceite v2. Nada de refazer form.
  const [ctaAtivo, setCtaAtivo] = useState(false);
  const capturaRef = useRef<HTMLDivElement>(null);
  const resultadoRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);

  const cidadesDaUF = useMemo(() => cidades.filter((c) => c.uf === ufSel), [cidades, ufSel]);
  const ufData = ufs.find((u) => u.uf === ufSel) ?? ufs[0];
  const territorio = cidadeSel
    ? { slug: cidadeSel, nome: cidades.find((c) => c.slug === cidadeSel)?.nome ?? cidadeSel, uf: ufSel }
    : { slug: `uf-${ufSel.toLowerCase()}`, nome: ufData.nome, uf: ufSel };

  function calcular() {
    const erroMedidas = erroDeMedidas(servico, valores as ValoresCalc);
    if (erroMedidas) { setErro(erroMedidas); setResultado(null); return; }
    setErro("");
    setCalculando(true);
    // Mesmo cálculo que o servidor refaz ao preparar a mensagem do WhatsApp.
    const r: ResultadoCalc = calcularServico(servico, valores as ValoresCalc, ufData);
    setResultado(r);
    setCalculando(false);
    setCtaAtivo(false);
    // F22: traz o resultado inteiro para a tela e leva o foco ao preço (role=status), para o usuário
    // perceber que o cálculo mudou. scroll-mt no container desconta a altura do cabeçalho fixo.
    requestAnimationFrame(() => {
      resultadoRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      statusRef.current?.focus();
    });
    fetch("/api/evento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        territorySlug: territorio.slug, nomeTerritorio: territorio.nome, uf: territorio.uf,
        tipo: "calculo", servico: servico.slug,
        meta: { areaEfetiva: r.areaEfetiva, totalMax: r.totalMax },
      }),
    }).catch(() => {});
    // Medição de origem (só com aceite, sem as medidas digitadas): mostra em que página a calculadora é usada.
    registrarTrafego({ tipo: "calculo", calculadora: servico.slug });
    // Funil (fase 7): cálculo concluído (calculadora + cidade). Só com aceite de cookies.
    registrarEventoFunil("calculo_concluido", { territorySlug: territorio.slug, calculadora: servico.slug });
  }

  function pedirOrcamentoCta() {
    setCtaAtivo(true);
    registrarEventoFunil("cta_pedido_clique", { territorySlug: territorio.slug, calculadora: servico.slug });
    // Leva o cliente direto ao pedido já preenchido (só falta WhatsApp e, se for o caso, a cidade).
    requestAnimationFrame(() => capturaRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-ink/10 bg-white p-6 shadow-[0_2px_0_0_rgba(28,25,23,0.06)] sm:p-8">
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="block">
            <span className={labelCls}>Onde é a obra? (estado)</span>
            <select className={inputCls} value={ufSel} onChange={(e) => { setUfSel(e.target.value); setCidadeSel(""); setResultado(null); }}>
              {ufs.map((u) => <option key={u.uf} value={u.uf}>{u.nome}</option>)}
            </select>
            <span className="mt-2 block text-xs text-ink-soft">O cálculo usa a referência do estado escolhido. Troque se a obra for em outro estado.</span>
          </label>
          <label className="block">
            <span className={labelCls}>Cidade <span className="font-normal text-ink-soft">(opcional)</span></span>
            <select className={inputCls} value={cidadeSel} onChange={(e) => { setCidadeSel(e.target.value); setResultado(null); }}>
              <option value="">— referência do estado —</option>
              {cidadesDaUF.map((c) => <option key={c.slug} value={c.slug}>{c.nome}</option>)}
            </select>
            <span className="mt-2 block text-xs text-ink-soft">A cidade identifica o pedido; o cálculo usa os mesmos fatores para todo o estado.</span>
          </label>
          {servico.campos.map((c) => (
            <label key={c.id} className="block">
              <span className={labelCls}>{c.label}{c.unidade ? <span className="font-normal text-ink-soft"> ({c.unidade})</span> : null}</span>
              {c.tipo === "numero" ? (
                <input
                  type="number" inputMode="decimal" min={c.min} max={c.max} step={c.passo ?? 1}
                  className={inputCls}
                  value={valores[c.id]}
                  // Campo vazio continua vazio enquanto a pessoa digita; a validação acontece ao calcular.
                  onChange={(e) => { setValores((v) => ({ ...v, [c.id]: e.target.value === "" ? "" : Number(e.target.value) })); setResultado(null); }}
                />
              ) : (
                <select
                  className={inputCls}
                  value={String(valores[c.id])}
                  onChange={(e) => { setValores((v) => ({ ...v, [c.id]: e.target.value })); setResultado(null); }}
                >
                  {c.opcoes?.map((o) => <option key={o.valor} value={o.valor}>{o.label}</option>)}
                </select>
              )}
            </label>
          ))}
        </div>
        {servico.dica && (
          <p className="mt-4 rounded-lg bg-paper px-4 py-2.5 text-sm text-ink-soft">💡 {servico.dica}</p>
        )}
        <button
          onClick={calcular}
          disabled={calculando}
          className="mt-6 w-full rounded-xl bg-accent px-6 py-4 font-display text-lg font-bold text-white shadow-[0_4px_0_0_#9A3412] transition hover:translate-y-0.5 hover:shadow-none disabled:opacity-60"
        >
          Calcular {servico.nome.toLowerCase()}
        </button>
        {erro && <p role="alert" className="mt-3 text-danger">{erro}</p>}
      </div>

      {resultado && (
        <div ref={resultadoRef} className="scroll-mt-24 rounded-2xl border-2 border-accent/30 bg-accent-soft p-6 sm:p-8">
          <p ref={statusRef} tabIndex={-1} role="status" className="text-sm font-semibold uppercase tracking-wide text-accent-dark outline-none">Estimativa para {territorio.nome} — referência de {ufData.nome}</p>
          <p className="mt-2 font-display text-3xl font-black text-ink sm:text-4xl">
            {brlFmt(resultado.totalMin)} <span className="text-ink-soft">a</span> {brlFmt(resultado.totalMax)}
          </p>
          <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <div className="rounded-xl bg-white p-4">
              <p className="text-ink-soft">Materiais</p>
              <p className="font-display text-xl font-bold text-ink">≈ {brlFmt(resultado.custoMateriais)}</p>
            </div>
            <div className="rounded-xl bg-white p-4">
              <p className="text-ink-soft">Mão de obra</p>
              <p className="font-display text-xl font-bold text-ink">≈ {brlFmt(resultado.custoMaoDeObra)}</p>
              <p className="text-xs text-ink-soft">{brlFmt(resultado.maoDeObraM2)}/m² × {resultado.areaEfetiva.toFixed(0)} m²</p>
            </div>
          </div>
          {/* F02: o pedido ao pedreiro é o CTA primário e vem LOGO abaixo do preço — antes dos afiliados
              e das listas longas. Leva ao formulário (abaixo) com o cálculo já embutido; o aceite e a
              escolha da cidade (se faltar) são atos afirmativos feitos lá, com a caixa nascendo desmarcada. */}
          <button
            onClick={pedirOrcamentoCta}
            className="mt-6 w-full rounded-xl bg-success px-6 py-4 font-display text-lg font-bold text-white shadow-[0_4px_0_0_#166534] transition hover:translate-y-0.5 hover:shadow-none"
          >
            Pedir orçamento a um pedreiro com este cálculo
          </button>
          <p className="mt-2 text-center text-xs text-ink-soft">Seu cálculo já vai junto. No formulário você confirma o WhatsApp, escolhe a cidade (se faltar) e autoriza o compartilhamento. Sem garantia de contratação.</p>
          {afiliados?.ativo && <MateriaisParaObra materiais={materiaisDoServico(resultado)} afiliados={afiliados} calculadora={servico.slug} />}
          {temKitDeMateriais(servico.slug) && (
            <p className="mt-3 text-sm">
              <Link href={`/materiais/${servico.slug}`} className="font-semibold text-accent-dark underline">Ver o kit completo de {servico.nome.toLowerCase()}</Link>
              <span className="text-ink-soft"> — materiais, ferramentas e EPI para o serviço.</span>
            </p>
          )}
          {/* Anúncio nativo "Patrocinado" (fase 20), posição materiais: depois do resultado/lista. Porte pelo
              total estimado. Não altera cálculo, ordem de profissionais nem preço; só aparece se houver peça. */}
          <AnuncioNativo
            posicao="materiais"
            cidade={cidadeSel || null}
            servico={servico.slug}
            porte={(() => { const t = ((resultado.totalMin + resultado.totalMax) / 2) * 100; return t < 500000 ? "pequeno" : t <= 3000000 ? "medio" : "grande"; })()}
          />
          <details className="mt-4 rounded-xl bg-white p-4">
            <summary className="cursor-pointer text-sm font-semibold text-accent-dark">Ver lista de materiais ({resultado.materiais.length} itens)</summary>
            <ul className="mt-3 divide-y divide-ink/10 text-sm">
              {resultado.materiais.map((m, i) => (
                <li key={i} className="flex justify-between py-2">
                  <span className="text-ink">{m.nome} <span className="text-ink-soft">({m.quantidade} {m.unidade})</span></span>
                  <span className="font-semibold text-ink">{brlFmt(m.custoTotal)}</span>
                </li>
              ))}
            </ul>
          </details>
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">
            Estimativa preliminar, não cotação local. Confira medidas, preços e condições da obra com um profissional antes de comprar ou executar.
          </p>
          <details className="mt-3 rounded-xl bg-white p-4">
            <summary className="cursor-pointer text-sm font-semibold text-accent-dark">Premissas e limites deste cálculo</summary>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-ink-soft">
              {resultado.observacoes.map((o, i) => <li key={i}>{o}</li>)}
            </ul>
            <Link href="/metodologia" className="mt-3 inline-block text-sm font-semibold text-accent-dark underline">Metodologia completa</Link>
          </details>
          <div ref={capturaRef} className="scroll-mt-24">
            <WhatsappCapture
              servico={servico}
              territorio={territorio}
              cidadesDaUF={cidadesDaUF}
              resumo={resumoDoResultado(servico, territorio.nome, resultado)}
              valores={valores as ValoresCalc}
              origem={ctaAtivo ? "calculadora_cta" : "calculadora"}
              afiliados={afiliados}
            />
          </div>
        </div>
      )}
    </div>
  );
}
