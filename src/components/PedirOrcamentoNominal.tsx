"use client";

import { useState } from "react";

interface Props {
  slug: string;
  nome: string;
  cidadeLabel: string | null;
}

/**
 * Pedido de orçamento NOMINAL (fase 8): "Pedir orçamento a [Nome]". Captura o WhatsApp + uma descrição
 * curta opcional + o consentimento v2 (versão nominal, obrigatório). Nunca diz "Contratar". O pedido vai
 * primeiro ao profissional do perfil; o cliente confirma pelo WhatsApp como de costume.
 */
export function PedirOrcamentoNominal({ slug, nome, cidadeLabel }: Props) {
  const primeiro = nome.split(/\s+/)[0] || "o profissional";
  const [zap, setZap] = useState("");
  const [descricao, setDescricao] = useState("");
  const [autoriza, setAutoriza] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [verificationUrl, setVerificationUrl] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");

  async function enviar() {
    const digitos = zap.replace(/\D/g, "");
    if (digitos.length < 10) { setErro("Digite um WhatsApp válido com DDD."); return; }
    if (!autoriza) { setErro("Marque a autorização para enviar seu contato ao profissional."); return; }
    setErro("");
    setEnviando(true);
    try {
      const resp = await fetch("/api/lead/nominal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, whatsapp: digitos, descricao, quoteConsent: autoriza, consentVersion: "2026-12-09" }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.verificationUrl) { setErro(data.error ?? "Não foi possível preparar seu pedido."); return; }
      setVerificationUrl(data.verificationUrl);
      setEnviado(true);
    } catch {
      setErro("Não conseguimos registrar agora. Tente de novo em instantes.");
    } finally {
      setEnviando(false);
    }
  }

  if (enviado) {
    return (
      <div className="rounded-xl border-2 border-green-600/30 bg-green-50 p-5">
        <p className="font-display text-lg font-bold text-green-800">Confirme pelo WhatsApp</p>
        <p className="mt-1 text-sm text-green-800/80">
          Abra o WhatsApp e envie a mensagem de confirmação sem alterar o texto (ela já leva sua autorização
          &quot;AUTORIZO CONTATO&quot;). Seu contato vai primeiro para {primeiro}; se ele não aceitar, só oferecemos
          a outro profissional se você autorizar. O link vale por 30 minutos.
        </p>
        <a href={verificationUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block rounded-lg bg-green-700 px-4 py-3 font-bold text-white">
          Confirmar no WhatsApp
        </a>
      </div>
    );
  }

  return (
    <div className="rounded-2xl bg-ink p-5 text-paper sm:p-6">
      <p className="font-display text-lg font-bold">Pedir orçamento a {primeiro}</p>
      <p className="mt-1 text-sm text-paper/70">
        Combine preço, prazo e execução direto com {primeiro}. Preço, prazo e execução são combinados com o
        profissional; o PedreirosBR não garante nem avalia o trabalho.
      </p>
      <label className="mt-4 block text-sm font-semibold">Seu WhatsApp com DDD
        <input
          type="tel"
          autoComplete="tel"
          aria-label="Seu WhatsApp com DDD"
          placeholder="Ex.: 11 98765-4321"
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper placeholder:text-paper/70"
          value={zap}
          onChange={(e) => setZap(e.target.value)}
        />
      </label>
      <label className="mt-4 block text-sm font-semibold">O que você precisa (opcional)
        <textarea
          aria-label="Descrição da obra"
          rows={3}
          maxLength={200}
          placeholder="Ex.: Rebocar um muro de uns 20 m² no quintal."
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper placeholder:text-paper/70"
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
        />
      </label>
      <label className="mt-4 flex cursor-pointer items-start gap-3 py-2 text-sm text-paper/90">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 accent-[#C2410C]"
          checked={autoriza}
          onChange={(e) => setAutoriza(e.target.checked)}
        />
        <span>
          Autorizo enviar meu telefone e pedido a <strong className="text-paper">{primeiro}</strong>
          {cidadeLabel ? <> em {cidadeLabel}</> : null}. O profissional pode pagar uma taxa ao PedreirosBR para
          receber meu contato. Se {primeiro} não aceitar, só ofereço a outro profissional se eu autorizar; e só
          quem aceitar recebe meu telefone. O pedido vale por 7 dias.
        </span>
      </label>
      <button
        onClick={enviar}
        disabled={enviando}
        className="mt-3 w-full rounded-xl bg-green-700 px-6 py-3 font-display font-bold text-white shadow-[0_3px_0_0_#14532d] transition hover:translate-y-0.5 hover:shadow-none disabled:opacity-60 sm:w-auto"
      >
        {enviando ? "Enviando…" : "Pedir orçamento"}
      </button>
      <p className="mt-3 text-xs text-paper/80">
        Ao confirmar no WhatsApp, você pede este orçamento. <a className="underline" href="/politica-de-privacidade">Privacidade</a>.
      </p>
      {erro && <p role="alert" className="mt-3 text-sm text-red-300">{erro}</p>}
    </div>
  );
}
