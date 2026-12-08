/**
 * Onboarding do perfil por WhatsApp (fase 8).
 *
 * O profissional verificado monta o RASCUNHO do perfil contando o que faz, as regiões que atende e há
 * quanto tempo trabalha — por TEXTO (vira a BIO) ou por ÁUDIO. Nada disso é público: só vai ao ar com
 * PUBLICAR (ver comandos.ts). Nunca cria perfil a partir de dado público/raspado: tudo parte do que o
 * próprio profissional manda pelo seu número.
 *
 * ÁUDIO: só é transcrito/resumido quando IA_API_KEY + IA_API_URL estão configuradas (API compatível com
 * OpenAI). Sem IA (padrão), o áudio recebe um pedido para mandar por texto e NADA de rede é chamado.
 * A IA só transcreve e resume o que a pessoa disse — sem inventar, sem elogio, sem "verificado/garantido".
 *
 * Os testes NUNCA chamam a IA de verdade: sem env de IA, exercitam o caminho "sem_ia"; com a IA simulada,
 * injetam um `fetch` falso. Nenhuma chave é lida, impressa nem gravada.
 */
type Env = Record<string, string | undefined>;

/** IA de transcrição/resumo configurada? Só com a URL e a chave presentes. Padrão: desligada. */
export function iaConfigurada(env: Env = process.env): boolean {
  return !!(env.IA_API_URL && env.IA_API_URL.trim() && env.IA_API_KEY && env.IA_API_KEY.trim());
}

/** Modelos (compatíveis com OpenAI), configuráveis por env com padrão seguro. */
function modeloTranscricao(env: Env = process.env): string {
  return (env.IA_MODELO_TRANSCRICAO ?? "whisper-1").trim() || "whisper-1";
}
function modeloResumo(env: Env = process.env): string {
  return (env.IA_MODELO_RESUMO ?? "gpt-4o-mini").trim() || "gpt-4o-mini";
}

const PROMPT_RESUMO =
  "Você redige a apresentação curta de um perfil de pedreiro para o site PedreirosBR, a partir da " +
  "transcrição do áudio que o próprio profissional gravou. Regras: escreva em português do Brasil, em " +
  "primeira pessoa, de 1 a 3 frases (até 500 caracteres). Use SOMENTE o que ele disse (serviços, regiões " +
  "e tempo de experiência). NÃO invente nada, não exagere, não prometa resultado, não use \"melhor\", " +
  "\"verificado\", \"garantido\" nem telefone/links. Se faltar informação, não preencha. Responda apenas " +
  "com o texto da apresentação, sem aspas.";

export type ResultadoAudio =
  | { ok: true; bio: string }
  | { ok: false; motivo: "sem_ia" | "transcricao_vazia" | "falha" };

type FetchLike = typeof fetch;

/**
 * Transcreve o áudio e redige um resumo honesto para a BIO. `baixar` entrega os bytes do áudio (reaproveita
 * baixarMidiaWhatsApp). `fetchImpl` é injetável só para teste (nunca chama a IA de verdade nos testes).
 * Sem IA configurada devolve {ok:false, motivo:"sem_ia"} SEM tocar a rede.
 */
export async function transcreverEResumirAudio(
  bytes: Buffer,
  mime: string | undefined,
  opts: { env?: Env; fetchImpl?: FetchLike } = {},
): Promise<ResultadoAudio> {
  const env = opts.env ?? process.env;
  if (!iaConfigurada(env)) return { ok: false, motivo: "sem_ia" };
  const f = opts.fetchImpl ?? fetch;
  const base = env.IA_API_URL!.trim().replace(/\/+$/, "");
  const chave = env.IA_API_KEY!.trim();
  try {
    // 1) Transcrição (multipart, compatível com /audio/transcriptions da OpenAI).
    const form = new FormData();
    const ext = mime?.includes("mp4") || mime?.includes("m4a") ? "m4a" : mime?.includes("mpeg") || mime?.includes("mp3") ? "mp3" : "ogg";
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mime || "audio/ogg" }), `audio.${ext}`);
    form.append("model", modeloTranscricao(env));
    form.append("language", "pt");
    const tr = await f(`${base}/audio/transcriptions`, {
      method: "POST", headers: { Authorization: `Bearer ${chave}` }, body: form,
    });
    if (!tr.ok) return { ok: false, motivo: "falha" };
    const trJson = (await tr.json()) as { text?: unknown };
    const transcricao = typeof trJson.text === "string" ? trJson.text.trim() : "";
    if (!transcricao) return { ok: false, motivo: "transcricao_vazia" };

    // 2) Redação do resumo (chat completions). Temperatura baixa: fiel ao que foi dito.
    const rs = await f(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: modeloResumo(env),
        temperature: 0.2,
        messages: [
          { role: "system", content: PROMPT_RESUMO },
          { role: "user", content: transcricao.slice(0, 4000) },
        ],
      }),
    });
    if (!rs.ok) return { ok: false, motivo: "falha" };
    const rsJson = (await rs.json()) as { choices?: { message?: { content?: unknown } }[] };
    const bruto = rsJson.choices?.[0]?.message?.content;
    const bio = typeof bruto === "string" ? bruto.trim() : "";
    if (!bio) return { ok: false, motivo: "transcricao_vazia" };
    return { ok: true, bio };
  } catch {
    return { ok: false, motivo: "falha" };
  }
}
