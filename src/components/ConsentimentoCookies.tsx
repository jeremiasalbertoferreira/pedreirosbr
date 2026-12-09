"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { EVENTO_ABRIR_PREFERENCIAS, cobreCategorias, gravarConsentimento } from "../lib/monetizacao/consentimento";
import { useConsentimento } from "../lib/monetizacao/useConsentimento";

type Props = { medicao: boolean; publicidade: boolean };

/**
 * Banner de consentimento (LGPD). Só é montado quando há algo opcional ligado (anúncio ou medição).
 * Recusar é tão fácil quanto aceitar. Nada opcional carrega antes do aceite.
 */
export function ConsentimentoCookies({ medicao, publicidade }: Props) {
  const { carregado, consentimento } = useConsentimento();
  const [aberto, setAberto] = useState(false);
  const [detalhes, setDetalhes] = useState(false);
  const bannerRef = useRef<HTMLDivElement | null>(null);
  // null = ainda não mexeu: o checkbox mostra o que já está salvo.
  const [marcaMedicao, setEscMedicao] = useState<boolean | null>(null);
  const [marcaPublicidade, setEscPublicidade] = useState<boolean | null>(null);
  const escMedicao = marcaMedicao ?? consentimento?.medicao ?? false;
  const escPublicidade = marcaPublicidade ?? consentimento?.publicidade ?? false;

  // O rodapé tem um link "Preferências de cookies" que reabre o painel.
  useEffect(() => {
    const abrir = () => { setAberto(true); setDetalhes(true); };
    window.addEventListener(EVENTO_ABRIR_PREFERENCIAS, abrir);
    return () => window.removeEventListener(EVENTO_ABRIR_PREFERENCIAS, abrir);
  }, []);

  // Enquanto o banner está visível, reserva espaço igual à sua altura no fim do corpo (só mobile),
  // para ele não cobrir rodapé nem CTAs (F01). No desktop ele flutua no canto e não empurra nada.
  // ResizeObserver remede só quando a altura muda de fato (ex.: painel "Escolher" abre), não a cada render.
  // Depende de `carregado`/`aberto` porque é isso que faz o banner entrar/sair do DOM.
  useEffect(() => {
    const el = bannerRef.current;
    if (!el) {
      document.body.style.setProperty("--altura-banner-cookies", "0px");
      return;
    }
    const definir = () => {
      const compacto = window.matchMedia("(min-width: 640px)").matches;
      document.body.style.setProperty("--altura-banner-cookies", compacto ? "0px" : `${el.offsetHeight}px`);
    };
    definir();
    const ro = new ResizeObserver(definir);
    ro.observe(el);
    window.addEventListener("resize", definir);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", definir);
      document.body.style.setProperty("--altura-banner-cookies", "0px");
    };
  }, [carregado, aberto]);

  if (!carregado || (cobreCategorias(consentimento, { medicao, publicidade }) && !aberto)) return null;

  function salvar(m: boolean, p: boolean) {
    const tinhaAnuncio = consentimento?.publicidade === true;
    gravarConsentimento({ medicao: medicao && m, publicidade: publicidade && p }, [...(medicao ? ["medicao"] : []), ...(publicidade ? ["publicidade"] : [])]);
    setAberto(false);
    setDetalhes(false);
    setEscMedicao(null);
    setEscPublicidade(null);
    // Quem retira o aceite de anúncios: recarrega para o script do Google sair da página.
    if (tinhaAnuncio && !(publicidade && p)) window.location.reload();
  }

  return (
    <div
      ref={bannerRef}
      role="dialog" aria-label="Preferências de cookies" aria-live="polite"
      className="fixed inset-x-0 bottom-0 z-[90] border-t border-ink/15 bg-paper px-4 py-3 shadow-[0_-4px_16px_rgba(28,25,23,0.12)] sm:inset-x-auto sm:bottom-4 sm:left-4 sm:max-w-md sm:rounded-2xl sm:border sm:shadow-[0_8px_24px_rgba(28,25,23,0.18)]"
    >
      <div className="mx-auto max-w-3xl text-sm text-ink sm:mx-0">
        {/* Primeira vista curta (F01): o detalhe completo fica no painel "Escolher" e nas políticas. */}
        <p className="font-semibold">Cookies e medição</p>
        <p className="mt-1 text-ink-soft">
          Cookies essenciais mantêm o site no ar. Com sua permissão, também usamos
          {medicao ? " medição de uso" : ""}{medicao && publicidade ? " e" : ""}{publicidade ? " anúncios" : ""}.
          Você pode recusar.{" "}
          <Link href="/politica-de-cookies" className="underline">Política de cookies</Link>.
        </p>
        {detalhes && (
          <div className="mt-3 space-y-2 rounded-lg bg-white p-3">
            <p className="text-ink-soft">
              Essenciais: sempre ativos (guardam esta escolha e protegem formulários).
              {medicao ? " A medição é simples, sem cookie e sem IP gravado: de onde vêm as visitas, quais calculadoras são usadas e quais links de lojas são clicados." : ""}
              {publicidade ? " Os anúncios do Google AdSense gravam cookies do Google." : ""}
              {" "}Recusar não tira nenhuma calculadora. Veja também a <Link href="/politica-de-privacidade" className="underline">política de privacidade</Link>.
            </p>
            {medicao && (
              <label className="flex min-h-12 items-start gap-2 py-1">
                <input type="checkbox" className="mt-1 h-6 w-6" checked={escMedicao} onChange={(e) => setEscMedicao(e.target.checked)} />
                <span><strong>Medição de origem e cliques.</strong> Sem cookie, sem IP gravado.</span>
              </label>
            )}
            {publicidade && (
              <label className="flex min-h-12 items-start gap-2 py-1">
                <input type="checkbox" className="mt-1 h-6 w-6" checked={escPublicidade} onChange={(e) => setEscPublicidade(e.target.checked)} />
                <span><strong>Publicidade (Google AdSense).</strong> Carrega o script e os cookies do Google.</span>
              </label>
            )}
          </div>
        )}
        {/* Recusar e Aceitar têm EXATAMENTE o mesmo tratamento visual (LGPD/ANPD): nenhum é destacado. */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => salvar(true, true)} className="min-h-11 rounded-xl border-2 border-ink bg-paper px-4 py-2 font-semibold text-ink">
            Aceitar tudo
          </button>
          <button type="button" onClick={() => salvar(false, false)} className="min-h-11 rounded-xl border-2 border-ink bg-paper px-4 py-2 font-semibold text-ink">
            Recusar opcionais
          </button>
        </div>
        <div className="mt-2">
          {detalhes ? (
            <button type="button" onClick={() => salvar(escMedicao, escPublicidade)} className="min-h-11 w-full rounded-xl border border-ink/30 bg-white px-4 py-2 font-semibold text-ink">
              Salvar minha escolha
            </button>
          ) : (
            <button type="button" onClick={() => setDetalhes(true)} className="inline-flex min-h-11 items-center px-1 py-2 text-sm font-semibold text-accent-dark underline">
              Escolher o que permitir
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
