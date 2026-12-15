"use client";

import { useMemo, useState } from "react";
import { campoVisivel, getQuantidade, padroes, validar, type ResultadoQ, type ValoresQ } from "../lib/quantidades";
import type { ConfigMonetizacao } from "../lib/monetizacao/config";
import { materiaisDaQuantidade } from "../lib/monetizacao/materiais";
import { MateriaisParaObra } from "./MateriaisParaObra";
import AnuncioNativo from "./AnuncioNativo";
import { registrarTrafego, registrarEventoFunil } from "../lib/monetizacao/cliente";
import { PedidoQuantidadeCta } from "./PedidoQuantidadeCta";

const inputCls =
  "mt-1.5 w-full rounded-xl border border-ink/15 bg-paper px-4 py-2.5 text-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20";
const labelCls = "block text-sm font-semibold text-ink";

/**
 * Calculadora de quantidade: roda inteira no navegador, sem rede e sem cadastro.
 * Recebe só o slug porque a função de cálculo não atravessa a fronteira servidor → cliente.
 */
export function CalculadoraQuantidade({ slug, siteUrl, afiliados, ufs = [], cidades = [] }: { slug: string; siteUrl: string; afiliados?: ConfigMonetizacao["afiliados"]; ufs?: { uf: string; nome: string }[]; cidades?: { slug: string; nome: string; uf: string }[] }) {
  const calc = getQuantidade(slug)!;
  const [valores, setValores] = useState<ValoresQ>(() => padroes(calc));
  const [resultado, setResultado] = useState<ResultadoQ | null>(null);
  const [erro, setErro] = useState("");
  const visiveis = useMemo(() => calc.campos.filter((c) => campoVisivel(c, valores)), [calc, valores]);

  function mudar(id: string, valor: number | string) {
    setValores((v) => ({ ...v, [id]: valor }));
    setResultado(null);
  }

  function calcular() {
    const problema = validar(calc, valores);
    if (problema) { setErro(problema); setResultado(null); return; }
    setErro("");
    setResultado(calc.calcular(valores));
    // Medição de origem (só com aceite): só o slug e a página, nunca as medidas digitadas.
    registrarTrafego({ tipo: "calculo", calculadora: slug });
    // Funil (fase 7): cálculo concluído. Só com aceite de cookies. Sem cidade nesta calculadora.
    registrarEventoFunil("calculo_concluido", { calculadora: slug });
  }

  // A lista sai do WhatsApp da própria pessoa, para quem ela escolher (loja ou pedreiro).
  const mensagem = resultado
    ? `Olá! Preciso de cotação para:\n${resultado.lista.map((i) => `• ${i}`).join("\n")}\n\nLista calculada em ${siteUrl}/calculadoras/${calc.slug}`
    : "";

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-ink/10 bg-white p-6 shadow-[0_2px_0_0_rgba(28,25,23,0.06)] sm:p-8">
        <div className="grid gap-5 sm:grid-cols-2">
          {visiveis.map((c) => (
            <label key={c.id} className="block">
              <span className={labelCls}>{c.label}{c.unidade ? <span className="font-normal text-ink-soft"> ({c.unidade})</span> : null}</span>
              {c.tipo === "numero" ? (
                <input
                  type="number" inputMode="decimal" min={c.min} max={c.max} step={c.passo ?? "any"}
                  className={inputCls}
                  value={valores[c.id]}
                  onChange={(e) => mudar(c.id, e.target.value === "" ? "" : Number(e.target.value))}
                />
              ) : (
                <select className={inputCls} value={String(valores[c.id])} onChange={(e) => mudar(c.id, e.target.value)}>
                  {c.opcoes?.map((o) => <option key={o.valor} value={o.valor}>{o.label}</option>)}
                </select>
              )}
              {c.ajuda && <span className="mt-2 block text-xs text-ink-soft">{c.ajuda}</span>}
            </label>
          ))}
        </div>
        <button
          onClick={calcular}
          className="mt-6 w-full rounded-xl bg-accent px-6 py-4 font-display text-lg font-bold text-white shadow-[0_4px_0_0_#9A3412] transition hover:translate-y-0.5 hover:shadow-none"
        >
          Calcular
        </button>
        {erro && <p role="alert" className="mt-3 text-danger">{erro}</p>}
      </div>

      {resultado && (
        <div className="rounded-2xl border-2 border-accent/30 bg-accent-soft p-6 sm:p-8">
          <p role="status" className="text-sm font-semibold uppercase tracking-wide text-accent-dark">{resultado.principal.rotulo}</p>
          <p className="mt-2 font-display text-3xl font-black text-ink sm:text-4xl">{resultado.principal.valor}</p>
          <dl className="mt-4 divide-y divide-ink/10 rounded-xl bg-white px-4 text-sm">
            {resultado.linhas.map((l) => (
              <div key={l.rotulo} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
                <dt className="text-ink-soft">{l.rotulo}</dt>
                <dd className="font-semibold text-ink">{l.valor}</dd>
              </div>
            ))}
          </dl>
          {afiliados?.ativo && <MateriaisParaObra materiais={materiaisDaQuantidade(slug, valores, resultado)} afiliados={afiliados} calculadora={slug} />}
          {/* Anúncio nativo "Patrocinado" (fase 20), posição materiais na calculadora de quantidade (sem
              porte: o cálculo de quantidade não tem valor estimado). Só aparece se houver peça. */}
          <AnuncioNativo posicao="materiais" servico={slug} />
          <div className="mt-5 rounded-2xl bg-ink p-5 text-paper sm:p-6">
            <p className="font-display text-lg font-bold">Peça cotação desta lista</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-paper/90">
              {resultado.lista.map((i) => <li key={i}>{i}</li>)}
            </ul>
            <a
              href={`https://wa.me/?text=${encodeURIComponent(mensagem)}`}
              target="_blank" rel="noopener noreferrer"
              className="mt-4 inline-block rounded-xl bg-success px-6 py-3 font-display font-bold text-white shadow-[0_3px_0_0_#166534] transition hover:translate-y-0.5 hover:shadow-none"
            >
              Enviar lista pelo WhatsApp
            </a>
            <p className="mt-3 text-xs text-paper/80">Abre o seu WhatsApp para você escolher a loja ou o profissional. Não coletamos seu número nesta página.</p>
          </div>
          {/* CTA (fase 7): pedir orçamento a um pedreiro com este cálculo (pedido já preenchido). */}
          <PedidoQuantidadeCta slug={slug} valores={valores} ufs={ufs} cidades={cidades} afiliados={afiliados} />
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">
            Conta de quantidade, não orçamento. Confira as medidas no local e as especificações do produto antes de comprar.
          </p>
        </div>
      )}
    </div>
  );
}
