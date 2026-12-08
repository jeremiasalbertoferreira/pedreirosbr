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

/**
 * Portfólio de fotos do perfil. LIGADO por padrão (decisão do dono: ter portfólio no ar).
 * Só "false" desliga; qualquer outro valor (ausente, vazio, "1") mantém ligado.
 *
 * Com false: nenhuma foto aparece na página pública, a rota de imagem responde 404,
 * e nenhum envio de foto é aceito (nem pelo WhatsApp nem pela página de edição).
 *
 * O portfólio só tem efeito quando o perfil público também está ligado
 * (perfilPublicoHabilitado): sem página de perfil não há onde a foto aparecer.
 */
export function portfolioHabilitado(env: Env = process.env): boolean {
  return (env.PORTFOLIO_ENABLED ?? "").trim().toLowerCase() !== "false";
}

/** Portfólio efetivo: perfil público ligado E portfólio ligado. */
export function portfolioAtivo(env: Env = process.env): boolean {
  return perfilPublicoHabilitado(env) && portfolioHabilitado(env);
}
