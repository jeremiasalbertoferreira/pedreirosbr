/**
 * IA opcional do escopo do cliente (fase 11).
 *
 * A IA, quando configurada (IA_API_KEY/IA_API_URL — as mesmas da fase 8), tem UM papel só aqui: EXTRAIR,
 * de um texto livre do cliente, QUAL das opções fechadas ele quis dizer. Ela NUNCA inventa um valor, NUNCA
 * calcula custo e NUNCA escreve o número do resumo (a faixa de custo vem sempre das calculadoras).
 *
 * Sem IA (padrão), esta função nem é chamada — o escopo usa as opções numeradas. Os testes NUNCA chamam a
 * IA de verdade: sem env de IA o caminho não roda; com IA simulada, injeta-se um `fetch` falso. Nenhuma
 * chave é lida, impressa nem gravada.
 */
import { iaConfigurada } from "./perfil-publico/onboarding";

type Env = Record<string, string | undefined>;
type FetchLike = typeof fetch;

function modeloResumo(env: Env = process.env): string {
  return (env.IA_MODELO_RESUMO ?? "gpt-4o-mini").trim() || "gpt-4o-mini";
}

/**
 * Devolve o ÍNDICE (0-based) da opção que o texto livre do cliente indica, ou null quando não dá para
 * mapear com confiança. Só toca a rede com IA configurada; devolve null sem IA (ou em qualquer falha).
 */
export async function extrairOpcaoComIA(
  texto: string,
  opcoes: string[],
  opts: { env?: Env; fetchImpl?: FetchLike } = {},
): Promise<number | null> {
  const env = opts.env ?? process.env;
  if (!iaConfigurada(env) || !opcoes.length) return null;
  const f = opts.fetchImpl ?? fetch;
  const base = env.IA_API_URL!.trim().replace(/\/+$/, "");
  const chave = env.IA_API_KEY!.trim();
  const lista = opcoes.map((o, i) => `${i + 1}. ${o}`).join("\n");
  const prompt =
    "Você classifica a resposta de um cliente em UMA das opções abaixo. Responda APENAS com o número da " +
    "opção (1 a " + opcoes.length + "). Se não der para decidir com segurança, responda 0. NÃO explique, " +
    "NÃO invente opção.\n\nOpções:\n" + lista;
  try {
    const rs = await f(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: modeloResumo(env),
        temperature: 0,
        messages: [
          { role: "system", content: prompt },
          { role: "user", content: String(texto).slice(0, 500) },
        ],
      }),
    });
    if (!rs.ok) return null;
    const json = (await rs.json()) as { choices?: { message?: { content?: unknown } }[] };
    const bruto = json.choices?.[0]?.message?.content;
    const m = typeof bruto === "string" ? /(\d{1,2})/.exec(bruto) : null;
    if (!m) return null;
    const n = Number(m[1]);
    return n >= 1 && n <= opcoes.length ? n - 1 : null;
  } catch {
    return null;
  }
}
