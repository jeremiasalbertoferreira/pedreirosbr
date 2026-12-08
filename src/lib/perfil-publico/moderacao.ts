/**
 * Moderação de fotos pelo operador, via WhatsApp. SÓ do número configurado em OWNER_ALERT_WHATSAPP.
 *
 * Comandos: APROVAR FOTO <codigo> (publica) e REMOVER FOTO <codigo> (recusa ou despublica, inclusive
 * depois de aprovada). O código é o curto, aleatório (nunca o id interno). Toda ação fica registrada
 * em PhotoModerationLog (quem, quando), sem os bytes da imagem.
 */
import { normalizarWhatsApp } from "../public-request";
import { perfilPublicoHabilitado, portfolioHabilitado } from "./config";
import { aprovarFoto, removerFoto } from "./fotos";

/** Verdadeiro só se o remetente é o operador (OWNER_ALERT_WHATSAPP). Fail-closed sem a variável. */
export function ehOperador(de: string): boolean {
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return false;
  return normalizarWhatsApp(de) === operador;
}

export type ComandoModeracao = { acao: "aprovar" | "remover"; codigo: string };

export function lerComandoModeracao(texto: string): ComandoModeracao | null {
  const t = texto.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  const m = /^(aprovar|remover)\s+foto\b[\s:.\-]*([a-z0-9]{4,16})\s*$/.exec(t);
  if (!m) return null;
  return { acao: m[1] === "aprovar" ? "aprovar" : "remover", codigo: m[2] };
}

/**
 * Trata APROVAR/REMOVER FOTO vindo do operador. Devolve true se era um comando de moderação do
 * operador e foi tratado (o webhook não segue para os outros fluxos). Com o perfil público ou o
 * portfólio desligados, ou se o remetente não é o operador, devolve false sem alterar nada.
 */
export async function tratarComandoModeracaoFoto(
  de: string,
  texto: string,
  responder: (para: string, texto: string) => Promise<void>,
): Promise<boolean> {
  if (!perfilPublicoHabilitado() || !portfolioHabilitado()) return false;
  if (!ehOperador(de)) return false;
  const comando = lerComandoModeracao(texto);
  if (!comando) return false;

  let resposta: string;
  if (comando.acao === "aprovar") {
    const r = await aprovarFoto(comando.codigo, "operador");
    resposta = !r.ok
      ? `Não encontrei uma foto pendente com o código ${comando.codigo}.`
      : r.jaAprovada
        ? `A foto ${comando.codigo} já estava publicada. Para tirá-la do ar: REMOVER FOTO ${comando.codigo}.`
        : `Pronto: a foto ${comando.codigo} foi publicada no perfil.`;
  } else {
    const r = await removerFoto(comando.codigo, { ator: "operador" });
    resposta = r.ok
      ? `Pronto: a foto ${comando.codigo} foi removida e não aparece mais no perfil.`
      : `Não encontrei uma foto com o código ${comando.codigo}.`;
  }

  try {
    await responder(de, resposta);
  } catch {
    console.error("[perfil-publico] resposta da moderação não enviada");
  }
  return true;
}
