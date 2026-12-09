"use client";

import { useMemo, useState } from "react";
import { criarOrcamentoPdf, type ItemOrcamento } from "../lib/orcamento-pdf";
import { QUANTIDADES, getQuantidade, padroes, campoVisivel, validar, type ValoresQ } from "../lib/quantidades";

const brlFmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface Props {
  /** Nome do profissional (cabeçalho do PDF). */
  profissional: string;
  /** Ofícios/especialidades por extenso (cabeçalho do PDF). */
  oficios: string[];
  /** WhatsApp do profissional (aparece no PDF, opcional). */
  whatsapp: string;
  /** Link do perfil público para o rodapé; vazio quando o perfil não está publicado. */
  perfilUrl: string;
  dominio: string;
  /** Oferta do Pro (fase 10): só vem preenchida quando a cobrança está ativa. */
  ofertaPro?: string;
}

/**
 * Converte uma linha de material da calculadora em item do orçamento, SEM preço. Só vira item quando tem a
 * forma "Nome: <quantidade> <unidade>" (quantidade de verdade, vinda da calculadora). Linhas sem número
 * (resultados geométricos, observações) devolvem `null` e viram referência, nunca um "1 vb" inventado.
 */
function materialParaItem(linha: string): ItemOrcamento | null {
  const idx = linha.indexOf(":");
  if (idx < 0) return null;
  const descricao = linha.slice(0, idx).trim();
  const resto = linha.slice(idx + 1).trim();
  const m = resto.match(/^(?:cerca de\s+|aprox\.?\s+|~\s*)?([\d][\d.,]*)\s*(.*)$/i);
  if (!descricao || !m) return null;
  const quantidade = Number(m[1].replace(/\./g, "").replace(",", ".")) || 0;
  if (quantidade <= 0) return null;
  const unidade = (m[2] || "un").trim().slice(0, 6) || "un";
  return { descricao, quantidade, unidade, valorUnitario: 0 };
}

const LABOR_PADRAO: ItemOrcamento = { descricao: "Mão de obra", quantidade: 1, unidade: "vb", valorUnitario: 0 };

/** Normaliza um telefone para o wa.me (55 + DDD + número), sem duplicar o 55 quando o usuário já o digitou. */
function numeroWa(raw: string): string {
  const d = raw.replace(/\D/g, "").replace(/^0+/, "");
  const nac = d.replace(/^55(?=\d{10,11}$)/, "");
  return nac.length >= 10 && nac.length <= 11 ? `55${nac}` : "";
}

/**
 * Gerador de orçamento em PDF para o pedreiro logado (fase 10). As QUANTIDADES e os MATERIAIS vêm das
 * calculadoras existentes (puras, sem rede); a MÃO DE OBRA e todos os VALORES são digitados pelo próprio
 * profissional — nunca inventados. Recalcular NÃO apaga a mão de obra nem os preços já digitados. O PDF sai
 * com nome/ofícios, validade e o rodapé do PedreirosBR, gerado aqui no navegador (nada do cliente é salvo).
 */
export function OrcamentoPdfPedreiro({ profissional, oficios, whatsapp, perfilUrl, dominio, ofertaPro }: Props) {
  const [servicoSlug, setServicoSlug] = useState<string>("");
  const calc = useMemo(() => (servicoSlug ? getQuantidade(servicoSlug) : undefined), [servicoSlug]);
  const [valores, setValores] = useState<ValoresQ>({});
  // Mão de obra / linhas livres do pedreiro (recalcular NÃO mexe aqui).
  const [maoObra, setMaoObra] = useState<ItemOrcamento[]>([{ ...LABOR_PADRAO }]);
  // Materiais pré-preenchidos pelas calculadoras (preço digitado pelo pedreiro, preservado ao recalcular).
  const [materiais, setMateriais] = useState<ItemOrcamento[]>([]);
  // Resultado geométrico / observações da calculadora, só para referência (não entram como item com preço).
  const [referencia, setReferencia] = useState<string[]>([]);
  const [cliente, setCliente] = useState("");
  const [clienteZap, setClienteZap] = useState("");
  const [validade, setValidade] = useState("15 dias");
  const [obs, setObs] = useState("");
  const [erro, setErro] = useState("");
  const [gerado, setGerado] = useState(false);

  const itens = useMemo(() => [...maoObra, ...materiais], [maoObra, materiais]);
  const total = itens.filter((i) => i.descricao.trim()).reduce((s, i) => s + Math.round((i.quantidade || 0) * (i.valorUnitario || 0) * 100), 0) / 100;

  function escolherServico(slug: string) {
    setServicoSlug(slug);
    const q = slug ? getQuantidade(slug) : undefined;
    setValores(q ? padroes(q) : {});
    setMateriais([]);
    setReferencia([]);
    setGerado(false);
  }

  function setValor(id: string, v: string, tipo: "numero" | "selecao") {
    setValores((atual) => ({ ...atual, [id]: tipo === "numero" ? Number(v.replace(",", ".")) || 0 : v }));
  }

  function preencherMateriais() {
    if (!calc) { setErro("Escolha um serviço para calcular os materiais."); return; }
    const invalido = validar(calc, valores);
    if (invalido) { setErro(invalido); return; }
    setErro("");
    const r = calc.calcular(valores);
    // Preserva os preços já digitados: casa pela descrição com os materiais atuais.
    const precoAtual = new Map(materiais.map((m) => [m.descricao, m.valorUnitario]));
    const novos: ItemOrcamento[] = [];
    const refs: string[] = [`${r.principal.rotulo}: ${r.principal.valor}`, ...r.linhas.map((l) => `${l.rotulo}: ${l.valor}`)];
    for (const linha of r.lista) {
      const item = materialParaItem(linha);
      if (item) novos.push({ ...item, valorUnitario: precoAtual.get(item.descricao) ?? 0 });
      else refs.push(linha); // linha descritiva/geométrica: vira referência, não item com preço
    }
    setMateriais(novos);
    setReferencia(refs);
  }

  function setLinha(lista: ItemOrcamento[], set: (f: (a: ItemOrcamento[]) => ItemOrcamento[]) => void, idx: number, campo: keyof ItemOrcamento, valor: string) {
    set((arr) => arr.map((it, i) => {
      if (i !== idx) return it;
      if (campo === "descricao" || campo === "unidade") return { ...it, [campo]: valor };
      return { ...it, [campo]: Number(valor.replace(",", ".")) || 0 };
    }));
  }

  function gerar(): ReturnType<typeof criarOrcamentoPdf> | null {
    try {
      return criarOrcamentoPdf({ profissional, oficios, whatsapp, perfilUrl: perfilUrl || undefined, dominio, cliente, local: "", validade, obs, itens });
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Confira os itens do orçamento.");
      return null;
    }
  }
  const nomeArquivo = `orcamento-${profissional.toLowerCase().replace(/\s+/g, "-").slice(0, 30) || "pedreirosbr"}.pdf`;

  function baixarPdf() {
    const r = gerar();
    if (!r) return;
    r.doc.save(nomeArquivo);
    setGerado(true);
    setErro("");
  }

  function enviarWhatsApp() {
    const r = gerar();
    if (!r) return;
    r.doc.save(nomeArquivo);
    setGerado(true);
    setErro("");
    const texto = `Olá${cliente ? ` ${cliente.split(" ")[0]}` : ""}! Segue o orçamento${total ? ` (${brlFmt(total)})` : ""}. O PDF foi baixado no seu aparelho — é só anexar aqui. Qualquer dúvida, me chame.`;
    const num = numeroWa(clienteZap);
    const url = num ? `https://wa.me/${num}?text=${encodeURIComponent(texto)}` : `https://wa.me/?text=${encodeURIComponent(texto)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  const CARTAO = "rounded-2xl border border-ink/10 bg-white p-5 sm:p-7";
  const CAMPO = "w-full rounded-xl border border-ink/20 bg-paper p-2.5 text-ink";

  function tabela(lista: ItemOrcamento[], set: (f: (a: ItemOrcamento[]) => ItemOrcamento[]) => void, podeRemover: boolean) {
    return (
      <div className="space-y-2">
        {lista.map((it, idx) => (
          <div key={idx} className="grid grid-cols-2 items-end gap-2 rounded-xl border border-ink/10 p-2 sm:grid-cols-[minmax(0,1fr)_70px_64px_96px_32px]">
            <label className="col-span-2 block min-w-0 sm:col-span-1">
              {idx === 0 && <span className="text-xs text-ink-soft">Descrição</span>}
              <input value={it.descricao} onChange={(e) => setLinha(lista, set, idx, "descricao", e.target.value)} className={`${CAMPO} mt-1`} placeholder="Ex.: Reboco da sala" />
            </label>
            <label className="block">
              {idx === 0 && <span className="text-xs text-ink-soft">Qtd</span>}
              <input type="number" value={it.quantidade} onChange={(e) => setLinha(lista, set, idx, "quantidade", e.target.value)} className={`${CAMPO} mt-1`} />
            </label>
            <label className="block">
              {idx === 0 && <span className="text-xs text-ink-soft">Unid.</span>}
              <input value={it.unidade} onChange={(e) => setLinha(lista, set, idx, "unidade", e.target.value)} className={`${CAMPO} mt-1`} />
            </label>
            <label className="block">
              {idx === 0 && <span className="text-xs text-ink-soft">Valor unit. R$</span>}
              <input type="number" value={it.valorUnitario} onChange={(e) => setLinha(lista, set, idx, "valorUnitario", e.target.value)} className={`${CAMPO} mt-1`} />
            </label>
            <button onClick={() => set((arr) => (arr.length > 1 || !podeRemover ? arr.filter((_, i) => i !== idx) : arr))} className="rounded-lg px-2 py-2 text-ink-soft hover:text-danger" title="Remover" disabled={podeRemover && lista.length === 1}>✕</button>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Serviço e medidas</h2>
        <p className="mt-1 text-sm text-ink-soft">As quantidades e os materiais vêm das calculadoras. Você digita a mão de obra e os valores — nada é inventado, e recalcular não apaga o que você já preencheu.</p>
        <label className="mt-3 block text-sm font-semibold text-ink">
          Serviço
          <select value={servicoSlug} onChange={(e) => escolherServico(e.target.value)} className={`${CAMPO} mt-1`}>
            <option value="">— escolher (opcional) —</option>
            {QUANTIDADES.map((q) => <option key={q.slug} value={q.slug}>{q.nome}</option>)}
          </select>
        </label>
        {calc && (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {calc.campos.filter((c) => campoVisivel(c, valores)).map((c) => (
              <label key={c.id} className="block text-sm font-semibold text-ink">
                {c.label}{c.unidade ? ` (${c.unidade})` : ""}
                {c.tipo === "numero" ? (
                  <input type="number" step={c.passo ?? "any"} value={String(valores[c.id] ?? "")} onChange={(e) => setValor(c.id, e.target.value, "numero")} className={`${CAMPO} mt-1`} />
                ) : (
                  <select value={String(valores[c.id] ?? "")} onChange={(e) => setValor(c.id, e.target.value, "selecao")} className={`${CAMPO} mt-1`}>
                    {c.opcoes?.map((o) => <option key={o.valor} value={o.valor}>{o.label}</option>)}
                  </select>
                )}
              </label>
            ))}
          </div>
        )}
        {calc && <button onClick={preencherMateriais} className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">Calcular materiais e pré-preencher</button>}
        {referencia.length > 0 && (
          <div className="mt-4 rounded-xl bg-paper p-3 text-sm text-ink-soft">
            <p className="font-semibold text-ink">Resultado do cálculo (referência):</p>
            <ul className="mt-1 list-disc pl-5">{referencia.map((l, i) => <li key={i}>{l}</li>)}</ul>
          </div>
        )}
      </section>

      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Mão de obra e serviços</h2>
        <p className="mt-1 text-sm text-ink-soft">Os valores são seus. Adicione quantas linhas precisar.</p>
        <div className="mt-3">{tabela(maoObra, setMaoObra, true)}</div>
        <button onClick={() => setMaoObra((arr) => [...arr, { descricao: "", quantidade: 1, unidade: "vb", valorUnitario: 0 }])} className="mt-3 rounded-lg border border-accent/40 px-4 py-2 text-sm font-semibold text-accent-dark hover:bg-accent-soft">+ Adicionar linha</button>
      </section>

      {materiais.length > 0 && (
        <section className={CARTAO}>
          <h2 className="font-display text-xl font-black text-ink">Materiais (das calculadoras)</h2>
          <p className="mt-1 text-sm text-ink-soft">Quantidades vindas da calculadora. Preencha o valor unitário de cada material.</p>
          <div className="mt-3">{tabela(materiais, setMateriais, false)}</div>
        </section>
      )}

      <section className={CARTAO}>
        <h2 className="font-display text-xl font-black text-ink">Cliente e condições</h2>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-ink-soft">Total do orçamento</span>
          <p className="font-display text-lg font-black text-ink">{brlFmt(total)}</p>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold text-ink">Nome do cliente (opcional)
            <input value={cliente} onChange={(e) => setCliente(e.target.value)} className={`${CAMPO} mt-1`} />
          </label>
          <label className="block text-sm font-semibold text-ink">WhatsApp do cliente (para enviar)
            <input value={clienteZap} onChange={(e) => setClienteZap(e.target.value)} className={`${CAMPO} mt-1`} placeholder="Ex.: 11 98765-4321" />
          </label>
          <label className="block text-sm font-semibold text-ink">Validade da proposta
            <input value={validade} onChange={(e) => setValidade(e.target.value)} className={`${CAMPO} mt-1`} />
          </label>
        </div>
        <label className="mt-3 block text-sm font-semibold text-ink">Condições / observações
          <textarea rows={2} value={obs} onChange={(e) => setObs(e.target.value)} className={`${CAMPO} mt-1`} placeholder="Ex.: Pagamento 50% no início e 50% na entrega. Materiais por conta do cliente." />
        </label>
        <div className="mt-4 flex flex-wrap gap-3">
          <button onClick={baixarPdf} className="inline-flex min-h-11 items-center rounded-xl bg-accent px-5 py-2.5 font-display font-bold text-white hover:bg-accent-dark">Baixar PDF</button>
          <button onClick={enviarWhatsApp} className="inline-flex min-h-11 items-center rounded-xl bg-success px-5 py-2.5 font-display font-bold text-white hover:bg-success-dark">Enviar pelo WhatsApp</button>
        </div>
        {erro && <p role="alert" className="mt-3 text-sm text-danger">{erro}</p>}
        {gerado && <p className="mt-3 text-sm text-success-dark">PDF gerado e baixado. O orçamento é seu — o PedreirosBR só monta o arquivo.</p>}
        <p className="mt-3 text-xs text-ink-soft">O PDF é gerado no seu aparelho; não guardamos os dados do cliente. Ao enviar pelo WhatsApp, anexe o PDF baixado — não enviamos nada pelo nosso número.</p>
      </section>

      {ofertaPro && (
        <section className={`${CARTAO} border-accent/30 bg-accent-soft`}>
          <p className="text-sm text-ink">{ofertaPro}</p>
        </section>
      )}
    </div>
  );
}
