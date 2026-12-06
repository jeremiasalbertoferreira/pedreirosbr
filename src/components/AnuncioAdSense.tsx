"use client";

import { useEffect, useRef } from "react";
import { registrarTrafego } from "../lib/monetizacao/cliente";
import { useConsentimento } from "../lib/monetizacao/useConsentimento";

declare global {
  interface Window { adsbygoogle?: unknown[] }
}

function carregarScript(client: string) {
  if (document.querySelector("script[data-pbr-adsense]")) return;
  const s = document.createElement("script");
  s.async = true;
  s.crossOrigin = "anonymous";
  s.dataset.pbrAdsense = "1";
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
  document.head.appendChild(s);
}

/**
 * Bloco do Google AdSense. Sem aceite de publicidade não renderiza nada (nem script, nem espaço vazio).
 * Com aceite, reserva a altura antes de o anúncio chegar para a página não pular.
 */
export function AnuncioAdSense({ client, slot, posicao, calculadora }: { client: string; slot: string; posicao: string; calculadora?: string }) {
  const { consentimento } = useConsentimento();
  const liberado = consentimento?.publicidade === true;
  const ins = useRef<HTMLModElement>(null);

  useEffect(() => {
    if (!liberado || !ins.current) return;
    carregarScript(client);
    if (ins.current.getAttribute("data-adsbygoogle-status")) return; // já preenchido (efeito duplicado em desenvolvimento)
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
      registrarTrafego({ tipo: "anuncio_exibido", calculadora });
    } catch { /* o script do Google pode estar bloqueado pelo navegador */ }
  }, [liberado, client, calculadora]);

  if (!liberado) return null;
  return (
    <aside aria-label="Publicidade" className={`pbr-anuncio pbr-anuncio-${posicao} my-8 min-h-[300px] overflow-hidden rounded-xl border border-ink/10 bg-white/60 p-3`}>
      <p className="mb-2 text-center text-[11px] uppercase tracking-wide text-ink-soft">Publicidade</p>
      <ins
        ref={ins}
        className="adsbygoogle"
        style={{ display: "block", minHeight: 250 }}
        data-ad-client={client}
        data-ad-slot={slot}
        data-ad-format="auto"
        data-full-width-responsive="true"
      />
    </aside>
  );
}
