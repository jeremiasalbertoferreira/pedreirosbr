/** Envio de eventos de medição pelo navegador. Só envia com o aceite de "medição". Nunca lança erro. */
import { consentimentoAtual } from "./consentimento";
import type { EventoTrafego } from "./trafego";

export type EventoParaEnviar = Partial<Omit<EventoTrafego, "tipo" | "pagina">> & {
  tipo: EventoTrafego["tipo"];
  pagina?: string;
};

/** Caminho da /lista carrega um token secreto: normaliza para "/lista" ANTES de sair do navegador. */
function paginaSemToken(pagina: string): string {
  return /^\/lista\/.+/.test(pagina) ? "/lista" : pagina;
}

export function registrarTrafego(evento: EventoParaEnviar) {
  try {
    if (!consentimentoAtual()?.medicao) return;
    void fetch("/api/monetizacao/evento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      // O token da /lista nunca sai do navegador: colapsamos aqui e o servidor colapsa de novo (defesa em profundidade).
      body: JSON.stringify({ ...evento, pagina: paginaSemToken(evento.pagina ?? window.location.pathname) }),
    }).catch(() => {});
  } catch {
    /* medição nunca pode quebrar a página */
  }
}

/**
 * Evento de funil do navegador (fase 7): calculo_concluido e cta_pedido_clique. Só com aceite de
 * cookies (medição). Reaproveita /api/evento (que grava na tabela Evento). Nunca quebra a página.
 */
export function registrarEventoFunil(
  tipo: "calculo_concluido" | "cta_pedido_clique",
  dados: { territorySlug?: string; calculadora?: string },
) {
  try {
    if (!consentimentoAtual()?.medicao) return;
    void fetch("/api/evento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({ tipo, territorySlug: dados.territorySlug, calculadora: dados.calculadora }),
    }).catch(() => {});
  } catch {
    /* medição nunca pode quebrar a página */
  }
}
