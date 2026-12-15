"use client";

import { useState } from "react";
import type { ServicoCalc } from "../oficios/types";
import type { ValoresCalc } from "../lib/calc/servico";
import type { ConfigMonetizacao } from "../lib/monetizacao/config";
import type { MaterialBusca } from "../lib/monetizacao/afiliados";
import { ListaConfirmacao } from "./ListaConfirmacao";
import AnuncioNativo from "./AnuncioNativo";

interface Props {
  servico: ServicoCalc;
  territorio: { slug: string; nome: string; uf: string };
  /** cidades do estado escolhido, para quem calculou só com a referência estadual */
  cidadesDaUF?: { slug: string; nome: string }[];
  /** texto mostrado na tela; a mensagem do WhatsApp é montada pelo servidor a partir de `valores` */
  resumo: string;
  /** medidas e opções do cálculo, para o servidor refazer a conta */
  valores: ValoresCalc;
  /** origem do lead enviada ao servidor. "calculadora_cta" quando veio do botão de pedir orçamento (fase 7). */
  origem?: "calculadora" | "calculadora_cta";
  /** links de afiliado (fase 18): usados no bloco "Sua lista de materiais" da confirmação. */
  afiliados?: ConfigMonetizacao["afiliados"];
}

/**
 * Captura do lead: 1 campo (WhatsApp) + opcional "quero orçamentos reais".
 * Sem cadastro, sem senha — a conversão mora no WhatsApp.
 */
export function WhatsappCapture({ servico, territorio: territorioDoCalculo, cidadesDaUF = [], resumo: resumoDoCalculo, valores, origem = "calculadora", afiliados }: Props) {
  // Quem calculou sem cidade pode informá-la aqui: sem ela o pedido não tem a quem ser encaminhado.
  const semCidade = territorioDoCalculo.slug.startsWith("uf-");
  const [cidadeAqui, setCidadeAqui] = useState("");
  const escolhida = cidadesDaUF.find((c) => c.slug === cidadeAqui);
  const territorio = semCidade && escolhida ? { slug: escolhida.slug, nome: escolhida.nome, uf: territorioDoCalculo.uf } : territorioDoCalculo;
  const resumo = semCidade && escolhida ? resumoDoCalculo.replace(territorioDoCalculo.nome, escolhida.nome) : resumoDoCalculo;
  const [zap, setZap] = useState("");
  // Consentimento (LGPD): a caixa de autorização NASCE DESMARCADA, inclusive no CTA. O clique no botão
  // "Pedir orçamento…" leva até aqui e destaca a caixa, mas o aceite é um ato afirmativo do dono do número.
  const [querOrcamentos, setQuerOrcamentos] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [verificationUrl, setVerificationUrl] = useState("");
  const [lista, setLista] = useState<{ codigo: string; materiais: MaterialBusca[] } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");

  async function enviar() {
    const digitos = zap.replace(/\D/g, "");
    if (digitos.length < 10) { setErro("Digite um WhatsApp válido com DDD."); return; }
    setErro("");
    setEnviando(true);
    try {
      const resp = await fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          servico: servico.slug,
          territorySlug: territorio.slug,
          uf: territorio.uf,
          whatsapp: digitos,
          valores,
          quoteConsent: querOrcamentos,
          // CTA só vale como "pedido pelo CTA" com aceite afirmativo E cidade conhecida; caso contrário é um
          // lead/cópia comum (origem "calculadora"). O servidor valida isso de novo (defesa em profundidade).
          origem: origem === "calculadora_cta" && querOrcamentos && !territorio.slug.startsWith("uf-") ? "calculadora_cta" : "calculadora",
          consentVersion: "2026-12-09",
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.verificationUrl) { setErro(data.error ?? "Não foi possível preparar o envio."); return; }
      setVerificationUrl(data.verificationUrl);
      setLista(data.lista && Array.isArray(data.lista.materiais) && typeof data.lista.codigo === "string" ? data.lista : null);
      setEnviado(true);
    } catch {
      setErro("Não conseguimos registrar agora. Tente de novo em instantes.");
    } finally {
      setEnviando(false);
    }
  }

  if (enviado) {
    return (
      <div className="mt-5 rounded-xl border-2 border-success/30 bg-success-soft p-5">
        <p className="font-display text-lg font-bold text-success-dark">Confirme para receber o resultado</p>
        <p className="mt-1 text-sm text-success-dark">
          Abra o WhatsApp e envie a mensagem de confirmação, sem alterar o texto. Você recebe a simulação na hora{querOrcamentos ? " e a mensagem já leva a sua autorização de contato (\"AUTORIZO CONTATO\"): respondemos dizendo se há profissional ativo na sua cidade" : ""}. O link vale por 30 minutos.
        </p>
        <a href={verificationUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block rounded-lg bg-success px-4 py-3 font-bold text-white">Confirmar e receber no WhatsApp</a>
        {lista && <ListaConfirmacao codigo={lista.codigo} materiais={lista.materiais} afiliados={afiliados} calculadora={servico.slug} />}
        {/* Anúncio nativo "Patrocinado" (fase 20), posição pedido_confirmado: ABAIXO da confirmação e da
            lista — nunca entre o cliente e o passo de confirmar. Só cidade e serviço; sem dado pessoal. */}
        <AnuncioNativo posicao="pedido_confirmado" cidade={territorio.slug.startsWith("uf-") ? null : territorio.slug} servico={servico.slug} />
      </div>
    );
  }

  return (
    <div className="mt-6 rounded-2xl bg-ink p-5 text-paper sm:p-6">
      <p className="font-display text-lg font-bold">Receba o resultado completo no WhatsApp</p>
      <p className="mt-1 text-sm text-paper/70">
        Lista de materiais, quantidades e faixa de preço — confirme seu número para receber a simulação.
      </p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="min-w-0 flex-1 text-sm font-semibold">Seu WhatsApp com DDD
        <input
          type="tel"
          autoComplete="tel"
          aria-label="WhatsApp para receber o resultado"
          placeholder="Ex.: 11 98765-4321"
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper placeholder:text-paper/70"
          value={zap}
          onChange={(e) => setZap(e.target.value)}
        />
        </label>
        <button
          onClick={enviar}
          disabled={enviando}
          className="rounded-xl bg-success px-6 py-3 font-display font-bold text-white shadow-[0_3px_0_0_#166534] transition hover:translate-y-0.5 hover:shadow-none disabled:opacity-60"
        >
          {enviando ? "Enviando…" : "Receber no WhatsApp"}
        </button>
      </div>
      {semCidade && cidadesDaUF.length > 0 && (
        <label className="mt-4 block text-sm font-semibold">Sua cidade
          <select
            aria-label="Cidade da obra"
            className="mt-2 w-full rounded-xl border border-paper/40 bg-ink px-4 py-3 text-paper"
            value={cidadeAqui}
            onChange={(e) => { setCidadeAqui(e.target.value); if (!e.target.value) setQuerOrcamentos(false); }}
          >
            <option value="">Minha cidade não está na lista</option>
            {cidadesDaUF.map((c) => <option key={c.slug} value={c.slug}>{c.nome}</option>)}
          </select>
          <span className="mt-2 block text-xs font-normal text-paper/80">O cálculo não muda. A cidade serve para encaminhar o pedido a um profissional de lá ou de uma cidade próxima da região, quando houver, se você autorizar abaixo.</span>
        </label>
      )}
      <label className="mt-4 flex cursor-pointer items-start gap-3 py-2 text-sm text-paper/90">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-[#C2410C]"
          checked={querOrcamentos}
          disabled={territorio.slug.startsWith("uf-")}
          onChange={(e) => setQuerOrcamentos(e.target.checked)}
        />
        <span>
          Autorizo compartilhar meu telefone e pedido para contato sobre orçamento. Meu contato vai para <strong className="text-paper">um profissional por vez</strong> da minha cidade ou de uma cidade próxima da região; o profissional pode pagar uma taxa ao PedreirosBR para recebê-lo. Se ele não aceitar, podemos oferecer a outro; só quem aceitar recebe meu telefone. O pedido vale por 7 dias.
          <span className="block text-xs text-paper/80">({resumo})</span>
        </span>
      </label>
      {territorio.slug.startsWith("uf-") && <p className="mt-2 text-xs text-paper/80">Escolha sua cidade acima para poder solicitar contato do profissional, quando disponível.</p>}
      <p className="mt-3 text-xs text-paper/80">Ao confirmar no WhatsApp, você solicita esta simulação. Compartilhamos seu telefone com um profissional da cidade ou de uma cidade próxima da região somente se marcar a opção acima. <a className="underline" href="/politica-de-privacidade">Privacidade</a>.</p>
      {erro && <p role="alert" className="mt-3 text-sm text-danger-on-dark">{erro}</p>}
    </div>
  );
}
