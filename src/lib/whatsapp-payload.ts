export interface MidiaImagem { id: string; mime?: string; }
export interface MidiaAudio { id: string; mime?: string; }
export interface MensagemMeta { id: string; from: string; type: "text" | "image" | "audio"; text: { body: string }; image?: MidiaImagem; audio?: MidiaAudio; timestamp?: number; }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("payload_invalido");
  return value as Record<string, unknown>;
}

/** Um ID, ou mais de um durante a migração entre contas da Meta (ver whatsapp-transicao.ts). */
export type IdsDoNumero = string | readonly string[];
function ehDoNumero(id: unknown, ids: IdsDoNumero): boolean {
  return typeof id === "string" && (typeof ids === "string" ? id === ids : ids.includes(id));
}

export interface EntradaMeta { from: string; timestamp?: number; }

function timestampValido(value: unknown): number | undefined {
  return typeof value === "string" && /^\d{1,13}$/.test(value) ? Number(value) : undefined;
}

/**
 * Entradas para a janela de 24h: TODA mensagem recebida de um número brasileiro, de qualquer tipo
 * (texto, imagem, áudio…), com o timestamp da Meta. Não lança em payload de entrega (statuses) nem
 * em item malformado — só ignora o que não serve. Sem guardar conteúdo. Os comandos continuam só em
 * texto (ver mensagensDoNumero).
 */
export function entradasDoNumero(payload: unknown, ids: IdsDoNumero): EntradaMeta[] {
  const body = record(payload);
  if (body.object !== "whatsapp_business_account" || !Array.isArray(body.entry)) return [];
  const entradas: EntradaMeta[] = [];
  for (const entry of body.entry) {
    if (!entry || typeof entry !== "object") continue;
    const changes = (entry as Record<string, unknown>).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const c = change as Record<string, unknown>;
      if (c.field !== "messages") continue;
      const value = c.value as Record<string, unknown> | undefined;
      const metadata = value?.metadata as Record<string, unknown> | undefined;
      if (!metadata || !ehDoNumero(metadata.phone_number_id, ids)) continue;
      if (!Array.isArray(value?.messages)) continue;
      for (const item of value!.messages as unknown[]) {
        if (!item || typeof item !== "object") continue;
        const m = item as Record<string, unknown>;
        if (typeof m.from !== "string" || !/^55\d{10,11}$/.test(m.from)) continue;
        entradas.push({ from: m.from, timestamp: timestampValido(m.timestamp) });
      }
    }
  }
  return entradas;
}

export interface MensagemRecrutamento { id: string; from: string; texto: string }

/**
 * Mensagens recebidas NO NÚMERO DE RECRUTAMENTO (fase 17), fluxo ISOLADO do oficial. Extrai um `texto`
 * a partir de texto livre, botão de resposta rápida (type "button": button.text/payload) ou interactive
 * (button_reply/list_reply). Áudio/imagem e outros tipos entram com texto "" (ainda disparam a resposta
 * "qualquer outra mensagem"). Não lança: só ignora o que não serve. Exige remetente brasileiro completo.
 */
export function mensagensRecrutamento(payload: unknown, ids: IdsDoNumero): MensagemRecrutamento[] {
  const body = record(payload);
  if (body.object !== "whatsapp_business_account" || !Array.isArray(body.entry)) return [];
  const out: MensagemRecrutamento[] = [];
  for (const entry of body.entry) {
    if (!entry || typeof entry !== "object") continue;
    const changes = (entry as Record<string, unknown>).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const c = change as Record<string, unknown>;
      if (c.field !== "messages") continue;
      const value = c.value as Record<string, unknown> | undefined;
      const metadata = value?.metadata as Record<string, unknown> | undefined;
      if (!metadata || !ehDoNumero(metadata.phone_number_id, ids)) continue;
      if (!Array.isArray(value?.messages)) continue;
      for (const item of value!.messages as unknown[]) {
        if (!item || typeof item !== "object") continue;
        const m = item as Record<string, unknown>;
        if (typeof m.id !== "string" || !m.id || m.id.length > 512) continue;
        if (typeof m.from !== "string" || !/^55\d{10,11}$/.test(m.from)) continue;
        let texto = "";
        if (m.type === "text" && m.text && typeof m.text === "object") {
          const b = (m.text as Record<string, unknown>).body;
          texto = typeof b === "string" ? b.slice(0, 1024) : "";
        } else if (m.type === "button" && m.button && typeof m.button === "object") {
          const btn = m.button as Record<string, unknown>;
          const t = typeof btn.text === "string" ? btn.text : typeof btn.payload === "string" ? btn.payload : "";
          texto = t.slice(0, 1024);
        } else if (m.type === "interactive" && m.interactive && typeof m.interactive === "object") {
          const it = m.interactive as Record<string, unknown>;
          const br = (it.button_reply ?? it.list_reply) as Record<string, unknown> | undefined;
          const t = br && typeof br === "object" ? (typeof br.title === "string" ? br.title : typeof br.id === "string" ? br.id : "") : "";
          texto = t.slice(0, 1024);
        }
        out.push({ id: m.id, from: m.from, texto });
      }
    }
  }
  return out;
}

export function mensagensDoNumero(payload: unknown, ids: IdsDoNumero): MensagemMeta[] {
  const body = record(payload);
  if (body.object !== "whatsapp_business_account" || !Array.isArray(body.entry)) throw new Error("payload_invalido");
  const messages: MensagemMeta[] = [];
  for (const entry of body.entry) {
    const e = record(entry);
    if (!Array.isArray(e.changes)) throw new Error("payload_invalido");
    for (const change of e.changes) {
      const c = record(change);
      if (c.field !== "messages") continue;
      const value = record(c.value);
      const metadata = record(value.metadata);
      if (!ehDoNumero(metadata.phone_number_id, ids)) continue;
      if (value.messages === undefined) continue; // status de entrega, não resposta
      if (!Array.isArray(value.messages)) throw new Error("payload_invalido");
      for (const item of value.messages) {
        const m = record(item);
        // Texto, imagem e áudio (onboarding por voz, fase 8) interessam; outros tipos são ignorados.
        if (m.type !== "text" && m.type !== "image" && m.type !== "audio") continue;
        if (typeof m.id !== "string" || !m.id || m.id.length > 512 || typeof m.from !== "string") throw new Error("payload_invalido");
        // Remetente de fora do Brasil não é erro do envelope: é só uma mensagem que não
        // atendemos. Rejeitar o lote inteiro com 400 fazia a Meta reenviar tudo, inclusive
        // as mensagens válidas que vieram junto.
        if (!/^55\d{10,11}$/.test(m.from)) continue;
        // timestamp da Meta em segundos (string). Inválido/ausente → undefined (o chamador usa o relógio).
        const ts = timestampValido(m.timestamp);
        if (m.type === "text") {
          const text = record(m.text);
          if (typeof text.body !== "string" || text.body.length > 4096) throw new Error("payload_invalido");
          messages.push({ id: m.id, from: m.from, type: "text", text: { body: text.body }, timestamp: ts });
        } else if (m.type === "audio") {
          // Áudio: media id para baixar depois. Sem media id usável, apenas ignora (janela já registrada).
          const audio = m.audio && typeof m.audio === "object" ? (m.audio as Record<string, unknown>) : {};
          if (typeof audio.id !== "string" || !audio.id || audio.id.length > 512) continue;
          const mime = typeof audio.mime_type === "string" ? audio.mime_type.slice(0, 100) : undefined;
          messages.push({ id: m.id, from: m.from, type: "audio", text: { body: "" }, audio: { id: audio.id, mime }, timestamp: ts });
        } else {
          // Imagem: guardamos o media id (para baixar depois) e a legenda, se houver. Imagem sem media id
          // usável é só ignorada (não derruba o lote com 400): a janela de 24h já é registrada à parte
          // (entradasDoNumero), de qualquer tipo de mensagem.
          const image = m.image && typeof m.image === "object" ? (m.image as Record<string, unknown>) : {};
          if (typeof image.id !== "string" || !image.id || image.id.length > 512) continue;
          const caption = typeof image.caption === "string" ? image.caption.slice(0, 1024) : "";
          const mime = typeof image.mime_type === "string" ? image.mime_type.slice(0, 100) : undefined;
          messages.push({ id: m.id, from: m.from, type: "image", text: { body: caption }, image: { id: image.id, mime }, timestamp: ts });
        }
      }
    }
  }
  return messages;
}
