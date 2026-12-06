"use client";

import { abrirPreferenciasDeCookies } from "../lib/monetizacao/consentimento";

/** Link do rodapé para reabrir o painel de consentimento. Só aparece quando o banner existe. */
export function PreferenciasCookiesLink() {
  return (
    <button type="button" onClick={abrirPreferenciasDeCookies} className="text-left underline hover:text-accent">
      Preferências de cookies
    </button>
  );
}
