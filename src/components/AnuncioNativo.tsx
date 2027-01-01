"use client";

/**
 * Anúncio nativo "Patrocinado" (fase 20). Busca a peça DEPOIS do carregamento (sem bloquear a página e sem
 * salto de layout: só ocupa altura quando há peça). A apresentação (rótulo, caixa, rel="sponsored") fica no
 * componente puro PecaAnuncio. Aqui ficam só a busca assíncrona e a medição de visibilidade (≥ 50% por 1 s)
 * que conta a impressão. Nunca recebe nem envia dado pessoal: manda só posição/cidade/serviço/porte.
 */
import { useEffect, useRef, useState } from "react";
import { PecaAnuncio, EspacoAnuncioDisponivel, type PecaAnuncioDados, type EspacoDisponivelDados } from "./PecaAnuncio";

interface Peca extends PecaAnuncioDados {
  tokenImpressao: string;
}
/** Aviso da casa para a posição sem anunciante: sem token, sem medição de impressão. */
interface PecaDaCasa extends EspacoDisponivelDados {
  casa: true;
}

export default function AnuncioNativo({ posicao, cidade, servico, porte }: {
  posicao: string; cidade?: string | null; servico?: string | null; porte?: string | null;
}) {
  const [peca, setPeca] = useState<Peca | null>(null);
  const [casa, setCasa] = useState<PecaDaCasa | null>(null);
  const ref = useRef<HTMLElement>(null);
  const impressaoEnviada = useRef(false);

  useEffect(() => {
    let cancelado = false;
    const q = new URLSearchParams({ posicao });
    if (cidade) q.set("cidade", cidade);
    if (servico) q.set("servico", servico);
    if (porte) q.set("porte", porte);
    fetch(`/api/anuncios/servir?${q.toString()}`, { cache: "no-store", credentials: "omit" })
      .then((r) => (r.status === 200 ? r.json() : null))
      // Atualiza (ou zera, no 204) a peça: contexto que mudou e não tem mais anúncio não deixa a peça antiga.
      .then((d) => {
        if (cancelado) return;
        const daCasa = !!d && (d as { casa?: unknown }).casa === true;
        setPeca(d && !daCasa ? (d as Peca) : null);
        setCasa(daCasa ? (d as PecaDaCasa) : null);
      })
      .catch(() => {});
    return () => { cancelado = true; };
  }, [posicao, cidade, servico, porte]);

  useEffect(() => {
    if (!peca || !ref.current) return;
    // Nova peça → nova medição (token próprio): libera o envio de impressão desta peça.
    impressaoEnviada.current = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const obs = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.intersectionRatio >= 0.5 && !impressaoEnviada.current) {
          timer = setTimeout(() => {
            if (impressaoEnviada.current) return;
            impressaoEnviada.current = true;
            fetch("/api/anuncios/impressao", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ token: peca.tokenImpressao }), keepalive: true, credentials: "omit",
            }).catch(() => {});
          }, 1000);
        } else if (e.intersectionRatio < 0.5 && timer) {
          clearTimeout(timer);
        }
      }
    }, { threshold: [0, 0.5, 1] });
    obs.observe(ref.current);
    return () => { if (timer) clearTimeout(timer); obs.disconnect(); };
  }, [peca]);

  if (casa) return <EspacoAnuncioDisponivel peca={casa} />;
  if (!peca) return null;
  return <PecaAnuncio peca={peca} innerRef={ref} />;
}
