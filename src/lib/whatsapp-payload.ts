export interface MensagemMeta { id: string; from: string; text: { body: string }; timestamp?: number; }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("payload_invalido");
  return value as Record<string, unknown>;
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
export function entradasDoNumero(payload: unknown, phoneId: string): EntradaMeta[] {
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
      if (!metadata || metadata.phone_number_id !== phoneId) continue;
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

export function mensagensDoNumero(payload: unknown, phoneId: string): MensagemMeta[] {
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
      if (metadata.phone_number_id !== phoneId) continue;
      if (value.messages === undefined) continue; // status de entrega, não resposta
      if (!Array.isArray(value.messages)) throw new Error("payload_invalido");
      for (const item of value.messages) {
        const m = record(item);
        if (m.type !== "text") continue;
        const text = record(m.text);
        if (typeof m.id !== "string" || !m.id || m.id.length > 512 ||
            typeof m.from !== "string" ||
            typeof text.body !== "string" || text.body.length > 4096) throw new Error("payload_invalido");
        // Remetente de fora do Brasil não é erro do envelope: é só uma mensagem que não
        // atendemos. Rejeitar o lote inteiro com 400 fazia a Meta reenviar tudo, inclusive
        // as mensagens válidas que vieram junto.
        if (!/^55\d{10,11}$/.test(m.from)) continue;
        // timestamp da Meta em segundos (string). Inválido/ausente → undefined (o chamador usa o relógio).
        const ts = typeof m.timestamp === "string" && /^\d{1,13}$/.test(m.timestamp) ? Number(m.timestamp) : undefined;
        messages.push({ id: m.id, from: m.from, text: { body: text.body }, timestamp: ts });
      }
    }
  }
  return messages;
}
