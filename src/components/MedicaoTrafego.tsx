"use client";

import { useEffect } from "react";
import { registrarTrafego } from "../lib/monetizacao/cliente";
import { useConsentimento } from "../lib/monetizacao/useConsentimento";

const CHAVE_SESSAO = "pbr_visita_registrada";

/**
 * Registra UMA vez por sessão do navegador a origem da visita (utm_* e domínio do referrer), e só com o
 * aceite de medição. Não grava cookie nem identificador; o servidor também não guarda IP.
 */
export function MedicaoTrafego() {
  const { consentimento } = useConsentimento();
  const autorizado = consentimento?.medicao === true;
  useEffect(() => {
    if (!autorizado) return;
    try {
      if (window.sessionStorage.getItem(CHAVE_SESSAO)) return;
      window.sessionStorage.setItem(CHAVE_SESSAO, "1");
    } catch { /* sem sessionStorage: registra e segue */ }
    const q = new URLSearchParams(window.location.search);
    let referrerHost: string | undefined;
    try { referrerHost = document.referrer ? new URL(document.referrer).hostname : undefined; } catch { /* referrer inválido */ }
    registrarTrafego({
      tipo: "visita",
      origem: q.get("utm_source") ?? undefined,
      meio: q.get("utm_medium") ?? undefined,
      campanha: q.get("utm_campaign") ?? undefined,
      referrerHost,
    });
  }, [autorizado]);
  return null;
}
