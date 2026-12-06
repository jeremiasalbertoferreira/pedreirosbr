/** Envio de eventos de medição pelo navegador. Só envia com o aceite de "medição". Nunca lança erro. */
import { consentimentoAtual } from "./consentimento";
import type { EventoTrafego } from "./trafego";

export type EventoParaEnviar = Partial<Omit<EventoTrafego, "tipo" | "pagina">> & {
  tipo: EventoTrafego["tipo"];
  pagina?: string;
};

export function registrarTrafego(evento: EventoParaEnviar) {
  try {
    if (!consentimentoAtual()?.medicao) return;
    void fetch("/api/monetizacao/evento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({ ...evento, pagina: evento.pagina ?? window.location.pathname }),
    }).catch(() => {});
  } catch {
    /* medição nunca pode quebrar a página */
  }
}
