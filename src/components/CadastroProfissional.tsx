"use client";

import { useMemo, useState } from "react";
import type { CidadeData } from "../lib/data/cidades";
import type { UFData } from "../lib/data/ufs";

/** Textos e números da proposta, calculados no servidor (src/lib/proposta.ts) e passados como props. */
export interface PropostaProps {
  gratisLimite: number;
  precoCliente: string;
  /** Fragmento "... por cliente" com a faixa por porte (fase 19): "de R$ 20 a R$ 50 por cliente, conforme o tamanho da obra" (ou "R$ 20 por cliente" com o porte desligado). */
  cobrancaCliente: string;
  assinatura: string;
  /** false na fase 1: a cobrança é apresentada como "em implantação". */
  modeloAtivo: boolean;
  /** Estado único da cobrança (fase 6): "ativa" | "pausada" (disjuntor) | "implantacao". */
  estadoCobranca?: "ativa" | "pausada" | "implantacao";
  consentVersion: string;
}

interface Props {
  ufs: UFData[];
  cidades: CidadeData[];
  /** quando o cadastro aparece dentro de uma página de cidade, já nasce nela */
  ufInicial?: string;
  cidadeInicial?: string;
  /** Recrutamento (fase 17): ref do convite (conviteToken de alta entropia) que vincula o candidato ao cadastro. */
  refInicial?: string;
  proposta: PropostaProps;
}

interface Resultado {
  verificationUrl: string;
}

/**
 * Cadastro do profissional (modelo novo): perfil grátis + opt-in opcional de receber contatos
 * de clientes. Dois aceites: termos (obrigatório) e "quero receber contatos" (opcional, desmarcado).
 * Um POST em /api/profissional e o pedreiro confirma o número no WhatsApp.
 */
export function CadastroProfissional({ ufs, cidades, ufInicial, cidadeInicial, refInicial, proposta }: Props) {
  const [nome, setNome] = useState("");
  const [zap, setZap] = useState("");
  const [consent, setConsent] = useState(false);
  const [recebePedidos, setRecebePedidos] = useState(false);
  const [uf, setUf] = useState(ufInicial ?? "SP");
  const [cidadeSlug, setCidadeSlug] = useState(cidadeInicial ?? "");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const [resultado, setResultado] = useState<Resultado | null>(null);

  const cidadesDaUF = useMemo(
    () => cidades.filter((c) => c.uf === uf).sort((a, b) => a.nome.localeCompare(b.nome)),
    [cidades, uf]
  );

  async function enviar() {
    const digitos = zap.replace(/\D/g, "");
    if (nome.trim().length < 2) { setErro("Digite seu nome."); return; }
    if (digitos.length < 10) { setErro("Digite um WhatsApp válido com DDD."); return; }
    if (!cidadeSlug) { setErro("Escolha a cidade onde você trabalha."); return; }
    if (!consent) { setErro("Confirme os termos para continuar."); return; }
    setErro("");
    setEnviando(true);
    // Indicação (fase 12): link /para-pedreiros?indicado_por=<slug>. Lido da URL no cliente; o servidor
    // valida o slug e só concede crédito a quem indicou quando ESTE perfil for publicado.
    let indicadoPor: string | undefined;
    let refUrl: string | undefined;
    try {
      const sp = new URLSearchParams(window.location.search);
      const v = sp.get("indicado_por");
      if (v && /^[a-z0-9-]{3,80}$/i.test(v.trim())) indicadoPor = v.trim().toLowerCase();
      const r = sp.get("ref");
      if (r && /^[a-f0-9]{32}$/i.test(r.trim())) refUrl = r.trim().toLowerCase();
    } catch { /* sem window/URL: segue sem indicação/ref */ }
    // Recrutamento (fase 17): o ref vem da prop (link do convite) ou da URL; vincula o candidato ao cadastro.
    const ref = (refInicial && /^[a-f0-9]{32}$/i.test(refInicial) ? refInicial.toLowerCase() : undefined) ?? refUrl;
    try {
      const resp = await fetch("/api/profissional", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nome: nome.trim(), whatsapp: digitos, territorySlug: cidadeSlug, uf,
          consent, recebePedidos, consentVersion: proposta.consentVersion,
          ...(indicadoPor ? { indicadoPor } : {}),
          ...(ref ? { ref } : {}),
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErro(data.error ?? "Não conseguimos registrar agora. Tente de novo em instantes.");
      } else {
        setResultado(data);
      }
    } catch {
      setErro("Não conseguimos registrar agora. Tente de novo em instantes.");
    } finally {
      setEnviando(false);
    }
  }

  if (resultado) {
    return (
      <div className="rounded-2xl border-2 border-success/30 bg-success-soft p-6 sm:p-8">
        <p className="font-display text-2xl font-black text-success-dark">Falta confirmar seu WhatsApp</p>
        <p className="mt-2 text-success-dark">
          Abra o WhatsApp e envie a mensagem de confirmação sem alterar o código. Só então seu cadastro será concluído. O link vale por 30 minutos.
        </p>
        <p className="mt-3 text-sm text-success-dark">
          Enquanto isso, use o gerador de orçamento em PDF grátis e mande orçamentos profissionais pros seus clientes.
        </p>
        <a href={resultado.verificationUrl} target="_blank" rel="noopener noreferrer" className="mt-4 inline-block rounded-xl bg-success px-6 py-3 font-display font-bold text-white hover:bg-success-dark">
          Confirmar no WhatsApp
        </a>
      </div>
    );
  }

  return (
    <div className="rounded-2xl bg-ink p-6 text-paper sm:p-8">
      <p className="font-display text-xl font-bold">Receba clientes da sua cidade — perfil grátis</p>
      <p className="mt-2 text-sm text-paper/80">
        Cadastre seus dados e confirme seu número no WhatsApp. O perfil é grátis e você pode publicá-lo depois
        enviando PUBLICAR PERFIL. {proposta.modeloAtivo
          ? `Os primeiros ${proposta.gratisLimite} clientes são grátis; depois, ${proposta.cobrancaCliente} ou a assinatura de ${proposta.assinatura}/mês.`
          : `A cobrança está em implantação: os primeiros ${proposta.gratisLimite} clientes grátis, depois ${proposta.cobrancaCliente} ou a assinatura de ${proposta.assinatura}/mês.`}
        {" "}Antes de qualquer cobrança você recebe o preço e só paga se aceitar. Sem fidelidade, sem exclusividade e sem garantia de quantidade. Cadastrar-se não inicia cobrança.
      </p>
      <p className="mt-3 text-sm text-paper/80">1. Cadastro grátis · 2. Confirmação do número · 3. Você escolhe receber os contatos dos clientes</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-semibold">Seu nome
        <input
          type="text"
          autoComplete="name"
          aria-label="Seu nome"
          placeholder="Seu nome"
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper placeholder:text-paper/70"
          value={nome}
          onChange={(e) => setNome(e.target.value)}
        />
        </label>
        <label className="block text-sm font-semibold">Seu WhatsApp com DDD
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          aria-label="Seu WhatsApp com DDD"
          placeholder="Seu WhatsApp com DDD"
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper placeholder:text-paper/70"
          value={zap}
          onChange={(e) => setZap(e.target.value)}
        />
        </label>
        <label className="block text-sm font-semibold">Estado onde trabalha
        <select
          aria-label="Estado onde trabalha"
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper"
          value={uf}
          onChange={(e) => { setUf(e.target.value); setCidadeSlug(""); }}
        >
          {ufs.map((u) => (
            <option key={u.uf} value={u.uf} className="text-ink">{u.nome}</option>
          ))}
        </select>
        </label>
        <label className="block text-sm font-semibold">Cidade onde trabalha
        <select
          aria-label="Cidade onde trabalha"
          className="mt-2 w-full rounded-xl border border-paper/40 bg-paper/10 px-4 py-3 text-paper"
          value={cidadeSlug}
          onChange={(e) => setCidadeSlug(e.target.value)}
        >
          <option value="" className="text-ink">— cidade onde você trabalha —</option>
          {cidadesDaUF.map((c) => (
            <option key={c.slug} value={c.slug} className="text-ink">{c.nome}</option>
          ))}
        </select>
        </label>
      </div>
      <label className="mt-4 flex min-h-12 cursor-pointer items-start gap-3 py-2 text-sm text-paper/90">
        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0" />
        <span>Li e aceito os <a className="underline" href="/termos">termos</a> e a <a className="underline" href="/politica-de-privacidade">política de privacidade</a>. Cadastrar-se é grátis e não inicia cobrança.</span>
      </label>
      <label className="mt-2 flex min-h-12 cursor-pointer items-start gap-3 py-2 text-sm text-paper/90">
        <input type="checkbox" checked={recebePedidos} onChange={e => setRecebePedidos(e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0" />
        <span>Quero receber contatos de clientes da minha cidade pelo WhatsApp: os primeiros {proposta.gratisLimite} grátis; depois, só se eu aceitar pagar. (Opcional — você pode ligar ou desligar quando quiser.)</span>
      </label>
      {/* F06: o botão fica sempre com cor cheia; quando os termos não estão aceitos usa aria-disabled e
          o clique mostra o erro inline (enviar() valida), em vez de parecer "apagado" e sem explicação. */}
      <button
        aria-describedby="cadastro-proximo-passo"
        onClick={enviar}
        disabled={enviando}
        aria-disabled={enviando || !consent}
        className="mt-4 w-full rounded-xl bg-accent px-6 py-3.5 font-display text-lg font-bold text-white shadow-[0_4px_0_0_#9A3412] transition hover:translate-y-0.5 hover:shadow-none"
      >
        {enviando ? "Criando seu perfil…" : "Criar meu perfil grátis"}
      </button>
      <p id="cadastro-proximo-passo" role="status" className="mt-3 text-sm text-paper/80">{!consent ? "Para continuar, leia e aceite os termos acima." : "Após enviar, você precisará confirmar este mesmo número no WhatsApp."}</p>
      {erro && <p role="alert" className="mt-3 text-sm text-danger-on-dark">{erro}</p>}
      <p className="mt-3 text-sm text-paper/80">
        Sua cidade não aparece? <a href="/contato" className="underline">Fale com o atendimento</a>. Selecione somente uma cidade onde você realmente atende.
      </p>
    </div>
  );
}
