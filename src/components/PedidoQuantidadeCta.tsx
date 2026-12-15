"use client";

import { useState } from "react";
import type { ValoresQ } from "../lib/quantidades";
import { registrarEventoFunil } from "../lib/monetizacao/cliente";
import type { ConfigMonetizacao } from "../lib/monetizacao/config";
import type { MaterialBusca } from "../lib/monetizacao/afiliados";
import { ListaConfirmacao } from "./ListaConfirmacao";
import AnuncioNativo from "./AnuncioNativo";

interface Props {
  slug: string;
  /** medidas digitadas na calculadora de quantidade; o servidor REFAZ a conta com elas */
  valores: ValoresQ;
  ufs: { uf: string; nome: string }[];
  cidades: { slug: string; nome: string; uf: string }[];
  /** links de afiliado (fase 18): usados no bloco "Sua lista de materiais" da confirmação. */
  afiliados?: ConfigMonetizacao["afiliados"];
}

/**
 * CTA "Pedir orçamento a um pedreiro com este cálculo" nas calculadoras de QUANTIDADE (fase 7). Abre o
 * pedido já preenchido (o servidor recalcula a quantidade a partir das medidas); pede WhatsApp + cidade +
 * o aceite v2 (desmarcado por padrão). origem = "calculadora_cta". Verificação em 1 passo, como no resto.
 */
export function PedidoQuantidadeCta({ slug, valores, ufs, cidades, afiliados }: Props) {
  const [aberto, setAberto] = useState(false);
  const [ufSel, setUfSel] = useState("SP");
  const [cidadeSel, setCidadeSel] = useState("");
  const [zap, setZap] = useState("");
  const [autoriza, setAutoriza] = useState(false); // LGPD: nasce DESMARCADO
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [verificationUrl, setVerificationUrl] = useState("");
  const [lista, setLista] = useState<{ codigo: string; materiais: MaterialBusca[] } | null>(null);

  const cidadesDaUF = cidades.filter((c) => c.uf === ufSel);

  function abrir() {
    setAberto(true);
    registrarEventoFunil("cta_pedido_clique", { territorySlug: cidadeSel || undefined, calculadora: slug });
  }

  async function enviar() {
    const digitos = zap.replace(/\D/g, "");
    if (digitos.length < 10) { setErro("Digite um WhatsApp válido com DDD."); return; }
    if (!cidadeSel) { setErro("Escolha sua cidade."); return; }
    if (!autoriza) { setErro("Marque a autorização para pedir orçamento a um profissional."); return; }
    setErro("");
    setEnviando(true);
    try {
      const resp = await fetch("/api/lead", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipoCalc: "quantidade", quantidadeSlug: slug, territorySlug: cidadeSel, uf: ufSel,
          whatsapp: digitos, valores, quoteConsent: true, origem: "calculadora_cta", consentVersion: "2026-12-09",
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok || !data.verificationUrl) { setErro(data.error ?? "Não foi possível preparar o envio."); return; }
      setVerificationUrl(data.verificationUrl);
      setLista(data.lista && Array.isArray(data.lista.materiais) && typeof data.lista.codigo === "string" ? data.lista : null);
    } catch {
      setErro("Não conseguimos registrar agora. Tente de novo em instantes.");
    } finally {
      setEnviando(false);
    }
  }

  if (verificationUrl) {
    return (
      <div className="mt-5 rounded-xl border-2 border-success/30 bg-success-soft p-5">
        <p className="font-display text-lg font-bold text-success-dark">Confirme para enviar seu pedido</p>
        <p className="mt-1 text-sm text-success-dark">Abra o WhatsApp e envie a mensagem de confirmação, sem alterar o texto. O link vale por 30 minutos.</p>
        <a href={verificationUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block rounded-lg bg-success px-4 py-3 font-bold text-white">Confirmar no WhatsApp</a>
        {lista && <ListaConfirmacao codigo={lista.codigo} materiais={lista.materiais} afiliados={afiliados} calculadora={slug} />}
        {/* Anúncio nativo "Patrocinado" (fase 20), posição pedido_confirmado: abaixo da confirmação e da
            lista. Só cidade e serviço; nunca dado pessoal. */}
        <AnuncioNativo posicao="pedido_confirmado" cidade={cidadeSel || null} servico={slug} />
      </div>
    );
  }

  if (!aberto) {
    return (
      <div className="mt-5">
        <button onClick={abrir} className="w-full rounded-xl border-2 border-success bg-success px-6 py-4 font-display text-lg font-bold text-white shadow-[0_4px_0_0_#166534] transition hover:translate-y-0.5 hover:shadow-none">
          Pedir orçamento a um pedreiro com este cálculo
        </button>
        <p className="mt-2 text-center text-xs text-ink-soft">Seu cálculo vai junto. Você escolhe a cidade e confirma o WhatsApp. Sem garantia de contratação.</p>
      </div>
    );
  }

  const campo = "mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper placeholder:text-paper/70";
  return (
    <div className="mt-5 rounded-2xl bg-ink p-5 text-paper sm:p-6">
      <p className="font-display text-lg font-bold">Pedir orçamento com este cálculo</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-semibold">Estado
          <select aria-label="Estado" className={`${campo} bg-ink`} value={ufSel} onChange={(e) => { setUfSel(e.target.value); setCidadeSel(""); }}>
            {ufs.map((u) => <option key={u.uf} value={u.uf}>{u.nome}</option>)}
          </select>
        </label>
        <label className="block text-sm font-semibold">Cidade
          <select aria-label="Cidade da obra" className={`${campo} bg-ink`} value={cidadeSel} onChange={(e) => setCidadeSel(e.target.value)}>
            <option value="">— selecionar —</option>
            {cidadesDaUF.map((c) => <option key={c.slug} value={c.slug}>{c.nome}</option>)}
          </select>
        </label>
      </div>
      <label className="mt-3 block text-sm font-semibold">Seu WhatsApp com DDD
        <input type="tel" autoComplete="tel" aria-label="WhatsApp para contato" placeholder="Ex.: 11 98765-4321" className={campo} value={zap} onChange={(e) => setZap(e.target.value)} />
      </label>
      <label className="mt-4 flex cursor-pointer items-start gap-3 py-2 text-sm text-paper/90">
        <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[#C2410C]" checked={autoriza} onChange={(e) => setAutoriza(e.target.checked)} />
        <span>Autorizo compartilhar meu telefone e pedido para contato sobre orçamento. Meu contato vai para <strong className="text-paper">um profissional por vez</strong>; o profissional pode pagar uma taxa ao PedreirosBR para recebê-lo. Se ele não aceitar, podemos oferecer a outro; só quem aceitar recebe meu telefone. O pedido vale por 7 dias.</span>
      </label>
      <button onClick={enviar} disabled={enviando} className="mt-2 w-full rounded-xl bg-success px-6 py-3 font-display font-bold text-white shadow-[0_3px_0_0_#166534] transition hover:translate-y-0.5 hover:shadow-none disabled:opacity-60">
        {enviando ? "Enviando…" : "Receber contato de um profissional"}
      </button>
      <p className="mt-3 text-xs text-paper/80">Ao confirmar no WhatsApp, você solicita o contato. <a className="underline" href="/politica-de-privacidade">Privacidade</a>.</p>
      {erro && <p role="alert" className="mt-3 text-sm text-danger-on-dark">{erro}</p>}
    </div>
  );
}
