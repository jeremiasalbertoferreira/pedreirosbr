/**
 * Envio de WhatsApp via Meta WhatsApp Business Cloud API (oficial).
 *
 * Funciona em modo "plug and play": se as variáveis de ambiente não estiverem
 * configuradas, todas as funções viram no-op silencioso (retornam ok:false com
 * motivo "nao_configurado") — o site continua 100% funcional sem WhatsApp.
 *
 * Variáveis necessárias (Coolify > PedreirosBR > Environment Variables):
 *   WHATSAPP_TOKEN           — token do usuário de sistema; respeitar validade/rotação
 *   WHATSAPP_PHONE_NUMBER_ID — ID do número registrado na Cloud API
 *   WHATSAPP_TEMPLATE_NAME   — opcional, default "resultado_calculadora_obra"
 *
 * Setup completo: docs/WHATSAPP_META_SETUP.md
 */

import { montarAvisoOperador, montarAvisoOperadorFoto, type SituacaoCidadeOperador } from "./aviso-operador";
import { numeroRecrutamento, templateRecrutamento } from "./captacao/config";

const GRAPH_VERSION = "v21.0";

/** Tamanho máximo que aceitamos baixar de uma mídia do WhatsApp (6 MB na entrada). */
const MAX_MIDIA_BYTES = 6 * 1024 * 1024;
const TIPOS_MIDIA_ACEITOS = ["image/jpeg", "image/png", "image/webp"];
// Áudio do onboarding por voz (fase 8): tipos que o WhatsApp entrega em nota de voz/áudio.
const TIPOS_AUDIO_ACEITOS = ["audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "audio/wav", "audio/x-wav"];
const MAX_AUDIO_BYTES = 16 * 1024 * 1024; // 16 MB — nota de voz costuma ser bem menor

export interface ResultadoEnvio {
  ok: boolean;
  motivo?: string;
  messageId?: string;
  /**
   * true só quando a própria Meta respondeu que recusou o envio por sobrecarga
   * ou limite de taxa (429/5xx com objeto de erro). Nesses casos nada foi
   * entregue e repetir é seguro. Timeout e erro de rede NÃO entram aqui: a
   * mensagem pode ter sido aceita, então seguem para conciliação manual.
   */
  retentavel?: boolean;
}

function recusaTemporaria(status: number, erro: unknown) {
  return !!erro && typeof erro === "object" && (status === 429 || status >= 500);
}

export function whatsappConfigurado(): boolean {
  return !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

/** Liberação operacional separada da cobrança; padrão fechado até homologação. */
export function avisosFinanceirosHabilitados(): boolean {
  return process.env.WHATSAPP_BILLING_TEMPLATES_ENABLED === "true";
}

/** Nomes e parâmetro correspondem aos textos revisados e submetidos à Meta. */
export async function enviarAvisoFinanceiro(
  zap: string, acao: string, cidade: string
): Promise<ResultadoEnvio> {
  if (!avisosFinanceirosHabilitados()) return { ok: false, motivo: "avisos_financeiros_desabilitados" };
  if (!["PAID", "CANCELLED"].includes(acao) || typeof cidade !== "string" || !cidade.trim() || cidade.length > 200) {
    return { ok: false, motivo: "aviso_financeiro_invalido" };
  }
  return enviarTemplate(zap, acao === "PAID" ? "pagamento_confirmado" : "assinatura_cancelada", [
    { type: "text", text: cidade.trim() },
  ]);
}

/** Normaliza para o formato internacional só dígitos: 55 + DDD + número. */
export function paraFormatoInternacional(zap: string): string {
  const d = zap.replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) return d;
  return `55${d}`;
}

interface TemplateParam {
  type: "text";
  text: string;
}

/**
 * Envio de modelo (template). `phoneId` é EXPLÍCITO: por padrão o número oficial
 * (WHATSAPP_PHONE_NUMBER_ID), usado por todos os fluxos existentes. O recrutamento (fase 17) passa o
 * número SEPARADO — nunca o oficial (ver enviarTemplateRecrutamento). Sem token/phoneId → no-op.
 */
async function enviarTemplate(
  para: string,
  templateNome: string,
  parametros: TemplateParam[],
  phoneId: string | undefined = process.env.WHATSAPP_PHONE_NUMBER_ID,
): Promise<ResultadoEnvio> {
  const token = process.env.WHATSAPP_TOKEN;
  if (!token || !phoneId) return { ok: false, motivo: "nao_configurado" };

  try {
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/messages`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: paraFormatoInternacional(para),
        type: "template",
        template: {
          name: templateNome,
          language: { code: "pt_BR" },
          components: [{ type: "body", parameters: parametros }],
        },
      }),
    });

    const data = (await resp.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { message?: string; code?: number };
    };

    if (!resp.ok) {
      console.error("[whatsapp] falha Meta:", resp.status, data.error?.code);
      return { ok: false, motivo: `http_${resp.status}`, retentavel: recusaTemporaria(resp.status, data.error) };
    }
    return { ok: true, messageId: data.messages?.[0]?.id };
  } catch {
    console.error("[whatsapp] erro de rede");
    return { ok: false, motivo: "erro_rede" };
  }
}

/**
 * Envia o resultado da calculadora para o lead que acabou de se cadastrar.
 * Usa o template aprovado "resultado_calculadora_obra" (ou WHATSAPP_TEMPLATE_NAME).
 *
 * @param zap    WhatsApp do lead (só dígitos, com DDD)
 * @param resumo Linha da simulação, ex.: "Reboco de parede: R$ 1.234–R$ 1.567 (40 m²)"
 * @param regiao Cidade/UF, ex.: "São Paulo/SP"
 */
export async function enviarResultadoCalculadora(
  zap: string,
  resumo: string,
  regiao: string
): Promise<ResultadoEnvio> {
  const template = process.env.WHATSAPP_TEMPLATE_NAME ?? "resultado_calculadora_obra";
  return enviarTemplate(zap, template, [
    { type: "text", text: resumo.slice(0, 900) },
    { type: "text", text: regiao.slice(0, 200) },
  ]);
}

/**
 * Mensagem de texto livre — só funciona dentro da janela de 24h aberta
 * quando o usuário responde (ex.: pedreiro mandou "QUERO" no webhook).
 * Fora da janela, a Meta rejeita: nesses casos use sempre template.
 */
export async function enviarMensagemTexto(zap: string, texto: string, phoneId: string | undefined = process.env.WHATSAPP_PHONE_NUMBER_ID): Promise<ResultadoEnvio> {
  const token = process.env.WHATSAPP_TOKEN;
  if (!token || !phoneId) return { ok: false, motivo: "nao_configurado" };

  try {
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/messages`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: paraFormatoInternacional(zap),
        type: "text",
        text: { body: texto.slice(0, 4000) },
      }),
    });

    const data = (await resp.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { message?: string; code?: number };
    };
    if (!resp.ok) {
      console.error("[whatsapp] falha texto Meta:", resp.status, data.error?.code);
      return { ok: false, motivo: `http_${resp.status}`, retentavel: recusaTemporaria(resp.status, data.error) };
    }
    return { ok: true, messageId: data.messages?.[0]?.id };
  } catch {
    console.error("[whatsapp] erro de rede (texto)");
    return { ok: false, motivo: "erro_rede" };
  }
}

/**
 * Convida um pedreiro da fila quando a cidade dele desperta (fase 2).
 * Usa o template aprovado "convite_territorio" (ou WHATSAPP_TEMPLATE_CONVITE).
 *
 * @param zap     WhatsApp do profissional (só dígitos, com DDD)
 * @param nome    Primeiro nome ou nome completo
 * @param cidade  "Osasco/SP"
 * @param posicao Posição dele na fila da cidade
 */
/**
 * O 3º parâmetro é a posição na fila, não demanda. Nenhum parâmetro do convite pode vir
 * de Territory.leads ou de TerritoryEvent; o portão de demanda (demanda.ts) garante que
 * a cidade tem pedidos válidos antes de qualquer convite.
 */
export async function enviarConviteTerritorio(
  zap: string,
  nome: string,
  cidade: string,
  posicao: number
): Promise<ResultadoEnvio> {
  const template = process.env.WHATSAPP_TEMPLATE_CONVITE ?? "convite_territorio";
  return enviarTemplate(zap, template, [
    { type: "text", text: nome.slice(0, 200) },
    { type: "text", text: cidade.slice(0, 200) },
    { type: "text", text: String(posicao) },
  ]);
}

/**
 * Entrega um lead novo no WhatsApp do pedreiro assinante da cidade.
 * Usa o template aprovado "novo_lead" (ou WHATSAPP_TEMPLATE_LEAD).
 *
 * @param zap             WhatsApp do assinante
 * @param cidade          "Osasco/SP"
 * @param servicoResumo   "Reboco de parede: R$ 1.240–R$ 1.580 (40 m²)"
 * @param whatsappCliente Telefone do cliente (só dígitos, com DDD)
 */
export async function enviarNovoLead(
  zap: string,
  cidade: string,
  servicoResumo: string,
  whatsappCliente: string
): Promise<ResultadoEnvio> {
  const template = process.env.WHATSAPP_TEMPLATE_LEAD ?? "novo_lead";
  return enviarTemplate(zap, template, [
    { type: "text", text: cidade.slice(0, 200) },
    { type: "text", text: servicoResumo.slice(0, 500) },
    { type: "text", text: whatsappCliente.slice(0, 20) },
  ]);
}

/** Nome do modelo da oferta paga sem telefone (fase 3). SEM padrão: só envia fora da janela se configurado. */
export function nomeModeloPedidoDisponivel(): string | undefined {
  const nome = (process.env.WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL ?? "").trim();
  return nome || undefined;
}

/**
 * Oferta de um pedido disponível ao profissional, SEM o telefone do cliente (fase 3), pelo modelo
 * aprovado `pedido_disponivel` (WHATSAPP_TEMPLATE_PEDIDO_DISPONIVEL). Usado só fora da janela de 24 h;
 * dentro da janela a oferta vai em texto livre. Variáveis: {{1}} cidade, {{2}} serviço, {{3}} preço.
 */
export async function enviarPedidoDisponivel(zap: string, cidade: string, servico: string, preco: string, mensalidade: string): Promise<ResultadoEnvio> {
  const template = nomeModeloPedidoDisponivel();
  if (!template) return { ok: false, motivo: "modelo_pedido_disponivel_ausente" };
  return enviarTemplate(zap, template, [
    { type: "text", text: cidade.slice(0, 200) },
    { type: "text", text: servico.slice(0, 200) },
    { type: "text", text: preco.slice(0, 40) },
    { type: "text", text: mensalidade.slice(0, 40) },
  ]);
}

/**
 * Lista ao operador dos candidatos locais (fase 17), pelo modelo UTILITY `captacao_candidatos_operador`
 * (WHATSAPP_TEMPLATE_CAPTACAO_OPERADOR). Sai do número OFICIAL, para OWNER_ALERT_WHATSAPP. 4 parâmetros:
 * {{1}} serviço, {{2}} Cidade/UF, {{3}} lista numa linha só, {{4}} link do painel. Funciona FORA da
 * janela de 24 h (é modelo). Os parâmetros já vêm saneados pelo chamador (sem quebra de linha etc.).
 */
export async function enviarListaCaptacaoOperador(
  zap: string, servico: string, cidadeUf: string, lista: string, painelUrl: string,
): Promise<ResultadoEnvio> {
  const template = (process.env.WHATSAPP_TEMPLATE_CAPTACAO_OPERADOR ?? "").trim() || "captacao_candidatos_operador";
  return enviarTemplate(zap, template, [
    { type: "text", text: servico },
    { type: "text", text: cidadeUf },
    { type: "text", text: lista },
    { type: "text", text: painelUrl },
  ]);
}

/**
 * TRAVA INVIOLÁVEL (fase 17): o número de recrutamento (separado) é resolvido por numeroRecrutamento, que
 * devolve undefined se faltar OU for igual ao oficial. Estas funções NUNCA usam WHATSAPP_PHONE_NUMBER_ID
 * e não têm fallback: sem número válido, não enviam (motivo "recrutamento_sem_numero").
 */
export async function enviarTemplateRecrutamento(para: string, templateNome: string, parametros: TemplateParam[]): Promise<ResultadoEnvio> {
  const phoneId = numeroRecrutamento();
  if (!phoneId) return { ok: false, motivo: "recrutamento_sem_numero" };
  return enviarTemplate(para, templateNome, parametros, phoneId);
}

export async function enviarMensagemTextoRecrutamento(para: string, texto: string): Promise<ResultadoEnvio> {
  const phoneId = numeroRecrutamento();
  if (!phoneId) return { ok: false, motivo: "recrutamento_sem_numero" };
  return enviarMensagemTexto(para, texto, phoneId);
}

/**
 * Convite ao candidato (fase 17) pelo modelo MARKETING `convite_profissional_captacao`
 * (WHATSAPP_TEMPLATE_RECRUTAMENTO), SEMPRE pelo número de recrutamento. 2 parâmetros de corpo: {{1}}
 * serviço, {{2}} Cidade/UF. Os dois botões (SIM/SAIR) e o rodapé são fixos do modelo, não vão como param.
 * NUNCA inclui dado do cliente (telefone, nome, endereço).
 */
export async function enviarConviteRecrutamento(zap: string, servico: string, cidadeUf: string): Promise<ResultadoEnvio> {
  return enviarTemplateRecrutamento(zap, templateRecrutamento(), [
    { type: "text", text: servico },
    { type: "text", text: cidadeUf },
  ]);
}

/**
 * Aviso interno ao operador sobre um pedido autorizado.
 * Usa o modelo aprovado "aviso_operador" (ou WHATSAPP_TEMPLATE_ALERT).
 * Não reutiliza "novo_lead", cujo texto é escrito para o profissional.
 */
export async function enviarAvisoOperador(
  zap: string,
  cidade: string,
  resumo: string,
  whatsappCliente: string,
  situacao: SituacaoCidadeOperador
): Promise<ResultadoEnvio> {
  const aviso = montarAvisoOperador({ cidade, resumo, whatsappCliente, situacao });
  return enviarTemplate(zap, aviso.template, aviso.parametros);
}

/** Aviso ao operador (fora da janela de 24h) de que há uma foto de perfil para moderar. */
export async function enviarAvisoOperadorFoto(zap: string, codigo: string, previewUrl?: string): Promise<ResultadoEnvio> {
  const aviso = montarAvisoOperadorFoto(codigo, previewUrl);
  return enviarTemplate(zap, aviso.template, aviso.parametros);
}

/** Nome do modelo da pergunta D+14 "fechou?" (fase 7). SEM padrão: vazio = não envia fora da janela. */
export function nomeModeloFechamento(): string | undefined {
  const nome = (process.env.WHATSAPP_TEMPLATE_FECHAMENTO ?? "").trim();
  return nome || undefined;
}

/**
 * Pergunta D+14 "fechou?" pelo modelo aprovado WHATSAPP_TEMPLATE_FECHAMENTO (fora da janela de 24 h).
 * Vazio = não configurado: não envia. Variáveis: {{1}} serviço, {{2}} bairro/cidade.
 */
export async function enviarFechamentoTemplate(zap: string, servico: string, cidade: string): Promise<ResultadoEnvio> {
  const template = nomeModeloFechamento();
  if (!template) return { ok: false, motivo: "modelo_fechamento_ausente" };
  return enviarTemplate(zap, template, [
    { type: "text", text: servico.slice(0, 200) },
    { type: "text", text: cidade.slice(0, 200) },
  ]);
}

/**
 * Envia uma IMAGEM (bytes já processados, WebP sem EXIF) ao profissional, dentro da janela de 24 h. Dois
 * passos na Graph API: faz upload da mídia (/media) e depois envia a mensagem de imagem pelo media id. Sem
 * token configurado vira no-op. Usada só na entrega das fotos do escopo do cliente (fase 11), junto do contato.
 */
export async function enviarImagemWhatsApp(zap: string, bytes: Buffer, contentType: string, caption: string): Promise<ResultadoEnvio> {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { ok: false, motivo: "nao_configurado" };
  const mime = contentType && /^image\//.test(contentType) ? contentType : "image/webp";
  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mime);
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), "foto.webp");
    const up = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/media`, {
      method: "POST", signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${token}` }, body: form,
    });
    const upData = (await up.json().catch(() => ({}))) as { id?: string; error?: { code?: number } };
    if (!up.ok || typeof upData.id !== "string") {
      return { ok: false, motivo: `http_${up.status}`, retentavel: recusaTemporaria(up.status, upData.error) };
    }
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/messages`, {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to: paraFormatoInternacional(zap), type: "image",
        image: { id: upData.id, caption: caption.slice(0, 900) },
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { code?: number } };
    if (!resp.ok) {
      console.error("[whatsapp] falha imagem Meta:", resp.status, data.error?.code);
      return { ok: false, motivo: `http_${resp.status}`, retentavel: recusaTemporaria(resp.status, data.error) };
    }
    return { ok: true, messageId: data.messages?.[0]?.id };
  } catch {
    console.error("[whatsapp] erro de rede (imagem)");
    return { ok: false, motivo: "erro_rede" };
  }
}

export type ResultadoMidia =
  | { ok: true; bytes: Buffer; contentType: string }
  | { ok: false; motivo: string };

/**
 * Baixa uma mídia recebida no webhook pela Graph API, em dois passos: primeiro a URL da mídia
 * (pelo media id), depois os bytes. Usa o mesmo token já configurado. Sem token configurado, ou
 * com tipo não suportado / tamanho acima de 6 MB, devolve ok:false sem baixar os bytes.
 */
export async function baixarMidiaWhatsApp(mediaId: string): Promise<ResultadoMidia> {
  return baixarMidiaInterna(mediaId, TIPOS_MIDIA_ACEITOS, MAX_MIDIA_BYTES);
}

/** Baixa um ÁUDIO recebido (nota de voz) no mesmo esquema de dois passos, só com tipos de áudio aceitos. */
export async function baixarAudioWhatsApp(mediaId: string): Promise<ResultadoMidia> {
  return baixarMidiaInterna(mediaId, TIPOS_AUDIO_ACEITOS, MAX_AUDIO_BYTES);
}

async function baixarMidiaInterna(mediaId: string, tiposAceitos: string[], maxBytes: number): Promise<ResultadoMidia> {
  const token = process.env.WHATSAPP_TOKEN;
  if (!token) return { ok: false, motivo: "nao_configurado" };
  if (typeof mediaId !== "string" || !/^[a-zA-Z0-9._-]{1,512}$/.test(mediaId)) return { ok: false, motivo: "media_id_invalido" };
  try {
    const metaResp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!metaResp.ok) return { ok: false, motivo: `http_${metaResp.status}` };
    const info = (await metaResp.json().catch(() => ({}))) as { url?: string; mime_type?: string; file_size?: number };
    if (typeof info.url !== "string" || !info.url.startsWith("https://")) return { ok: false, motivo: "sem_url" };
    const mime = (info.mime_type ?? "").split(";")[0].trim().toLowerCase();
    if (mime && !tiposAceitos.includes(mime)) return { ok: false, motivo: "tipo_invalido" };
    if (typeof info.file_size === "number" && info.file_size > maxBytes) return { ok: false, motivo: "muito_grande" };
    // A URL da mídia fica no domínio da Meta; exige o mesmo token no Authorization.
    const host = new URL(info.url).hostname;
    if (!/(^|\.)(facebook\.com|fbcdn\.net|whatsapp\.net)$/.test(host)) return { ok: false, motivo: "host_invalido" };
    const bytesResp = await fetch(info.url, {
      method: "GET",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!bytesResp.ok) return { ok: false, motivo: `http_${bytesResp.status}` };
    // Leitura em STREAMING com corte: aborta assim que passar de 6 MB, sem bufferizar o excedente.
    const reader = bytesResp.body?.getReader();
    if (!reader) return { ok: false, motivo: "vazia" };
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { await reader.cancel(); return { ok: false, motivo: "muito_grande" }; }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const buf = Buffer.concat(chunks);
    if (buf.length === 0) return { ok: false, motivo: "vazia" };
    return { ok: true, bytes: buf, contentType: mime || "application/octet-stream" };
  } catch {
    console.error("[whatsapp] erro ao baixar mídia");
    return { ok: false, motivo: "erro_rede" };
  }
}
