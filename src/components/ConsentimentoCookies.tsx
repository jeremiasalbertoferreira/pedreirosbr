"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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
      role="dialog" aria-label="Preferências de cookies" aria-live="polite"
      className="fixed inset-x-0 bottom-0 z-[90] border-t border-ink/15 bg-paper px-4 py-4 shadow-[0_-4px_16px_rgba(28,25,23,0.12)]"
    >
      <div className="mx-auto max-w-3xl text-sm text-ink">
        <p className="font-semibold">Cookies e medição</p>
        <p className="mt-1 text-ink-soft">
          Usamos o armazenamento essencial para o site funcionar. Com a sua permissão, também usamos
          {publicidade ? " anúncios do Google AdSense (que gravam cookies do Google)" : ""}
          {publicidade && medicao ? " e " : ""}
          {medicao ? " uma medição simples, sem cookie, de onde vêm as visitas, de quais calculadoras são usadas e de quais links de lojas são clicados" : ""}.
          Você pode recusar e continuar usando todas as calculadoras. Detalhes na{" "}
          <Link href="/politica-de-cookies" className="underline">política de cookies</Link> e na{" "}
          <Link href="/politica-de-privacidade" className="underline">política de privacidade</Link>.
        </p>
        {detalhes && (
          <div className="mt-3 space-y-2 rounded-lg bg-white p-3">
            <p className="text-ink-soft">Essenciais: sempre ativos (guardam esta escolha e protegem formulários).</p>
            {medicao && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={escMedicao} onChange={(e) => setEscMedicao(e.target.checked)} />
                <span><strong>Medição de origem e cliques.</strong> Sem cookie, sem IP gravado.</span>
              </label>
            )}
            {publicidade && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={escPublicidade} onChange={(e) => setEscPublicidade(e.target.checked)} />
                <span><strong>Publicidade (Google AdSense).</strong> Carrega o script e os cookies do Google.</span>
              </label>
            )}
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => salvar(true, true)} className="min-h-11 rounded-lg bg-ink px-4 py-2 font-semibold text-paper">
            Aceitar tudo
          </button>
          <button type="button" onClick={() => salvar(false, false)} className="min-h-11 rounded-lg border border-ink/30 bg-white px-4 py-2 font-semibold text-ink">
            Recusar opcionais
          </button>
          {detalhes ? (
            <button type="button" onClick={() => salvar(escMedicao, escPublicidade)} className="min-h-11 rounded-lg border border-ink/30 bg-white px-4 py-2 font-semibold text-ink">
              Salvar minha escolha
            </button>
          ) : (
            <button type="button" onClick={() => setDetalhes(true)} className="min-h-11 rounded-lg px-3 py-2 font-semibold text-accent-dark underline">
              Escolher
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
