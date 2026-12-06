"use client";

import { useMemo, useSyncExternalStore } from "react";
import { EVENTO_CONSENTIMENTO, interpretarConsentimento, lerBruto, type Consentimento } from "./consentimento";

function assinar(aviso: () => void) {
  window.addEventListener(EVENTO_CONSENTIMENTO, aviso);
  window.addEventListener("storage", aviso);
  return () => {
    window.removeEventListener(EVENTO_CONSENTIMENTO, aviso);
    window.removeEventListener("storage", aviso);
  };
}

/**
 * Estado do consentimento.
 * `carregado` é falso no servidor e na primeira renderização: nada que dependa de aceite
 * (script de anúncio, medição, banner) aparece antes de o navegador responder.
 */
export function useConsentimento(): { carregado: boolean; consentimento: Consentimento | null } {
  const bruto = useSyncExternalStore<string | null | undefined>(assinar, () => lerBruto() ?? "", () => undefined);
  return useMemo(
    () => ({ carregado: bruto !== undefined, consentimento: bruto ? interpretarConsentimento(bruto) : null }),
    [bruto],
  );
}
