"use client";

import { useState } from "react";

/** Botões para o pedreiro (ou o cliente) mandar o perfil adiante: WhatsApp e copiar link. */
export function CompartilharPerfil({ url, titulo }: { url: string; titulo: string }) {
  const [copiado, setCopiado] = useState(false);
  const texto = `${titulo}: ${url}`;
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(texto)}`;

  async function copiar() {
    try {
      await navigator.clipboard.writeText(url);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      setCopiado(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <a
        href={whatsapp}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center justify-center rounded-xl border-2 border-ink/15 bg-white px-4 py-2.5 font-semibold text-ink hover:border-accent"
      >
        Compartilhar no WhatsApp
      </a>
      <button
        type="button"
        onClick={copiar}
        className="inline-flex min-h-11 items-center justify-center rounded-xl border-2 border-ink/15 bg-white px-4 py-2.5 font-semibold text-ink hover:border-accent"
      >
        {copiado ? "Link copiado!" : "Copiar link"}
      </button>
      <span role="status" className="sr-only">{copiado ? "Link copiado" : ""}</span>
    </div>
  );
}
