/**
 * Perfil público do pedreiro (/pedreiro/[slug]).
 *
 * DESLIGADO POR PADRÃO: sem PERFIL_PUBLICO_ENABLED=true (lido em runtime, a cada pedido), a rota responde 404,
 * o sitemap não lista perfis e os comandos de perfil pelo WhatsApp são ignorados. Mesmo com a flag ligada,
 * só aparece o perfil de quem pediu para publicar (Professional.perfilPublicoOptIn).
 */
type Env = Record<string, string | undefined>;

export function perfilPublicoHabilitado(env: Env = process.env): boolean {
  return (env.PERFIL_PUBLICO_ENABLED ?? "").trim().toLowerCase() === "true";
}
