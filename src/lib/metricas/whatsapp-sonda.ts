/**
 * Sonda do WhatsApp — o site confere sozinho se ainda consegue falar com a Meta.
 *
 * O monitor de qualidade (whatsapp-qualidade.ts) roda 1x/dia e, quando a Meta não responde, mantém o
 * último estado em silêncio. A sonda cobre esse buraco: a cada poucos minutos faz uma leitura barata do
 * número oficial com o mesmo token do envio. Se a Meta recusar (token vencido, número movido para outra
 * conta, permissão retirada, número desconectado), grava o estado, mostra em /api/health e avisa por
 * e-mail (alerta-externo.ts) — nunca pelo próprio WhatsApp, que é justamente o que parou.
 *
 * Uma vez por dia também pergunta à Meta quando o token vence e avisa antes do vencimento.
 *
 * Só leitura: não envia mensagem, não muda nada na Meta, não toca em pedido, cobrança nem distribuição.
 * Nos testes a rede é simulada; nunca chamamos a Meta de verdade.
 */
import type { PrismaClient } from "@prisma/client";
import { whatsappConfigurado } from "../whatsapp";
import { alertarForaDoWhatsappUmaVez } from "../alerta-externo";

type Env = Record<string, string | undefined>;

const GRAPH_VERSION = "v21.0";
export const SONDA_KEY = "whatsapp:sonda";
export const SONDA_RUN_KEY = "whatsapp:sonda:lastRunAt";
export const TOKEN_KEY = "whatsapp:token";
export const TOKEN_RUN_KEY = "whatsapp:token:lastRunAt";
const SENTINELA = "1970-01-01T00:00:00.000Z";

function inteiroEntre(valor: string | undefined, min: number, max: number, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

/** Minutos entre sondagens (padrão 15; faixa 5–1440). */
export function sondaIntervaloMin(env: Env = process.env): number {
  return inteiroEntre(env.WHATSAPP_SONDA_MINUTOS, 5, 1440, 15);
}
/** Falhas seguidas de causa passageira (rede, Meta fora) antes de avisar (padrão 2; faixa 1–20). */
export function sondaFalhasParaAlerta(env: Env = process.env): number {
  return inteiroEntre(env.WHATSAPP_SONDA_FALHAS_ALERTA, 1, 20, 2);
}
/** Dias antes do vencimento do token para avisar (padrão 7; faixa 1–60). */
export function tokenDiasAviso(env: Env = process.env): number {
  return inteiroEntre(env.WHATSAPP_TOKEN_DIAS_AVISO, 1, 60, 7);
}

export type MotivoSonda =
  | "ok" | "token_invalido" | "numero_inacessivel" | "sem_permissao" | "numero_desconectado" | "numero_banido"
  | "limite_meta" | "meta_indisponivel" | "erro_rede" | `http_${number}`;

export interface EstadoSonda {
  ok: boolean;
  motivo: MotivoSonda;
  http: number | null;
  verificadoEm: string;
  falhandoDesde: string | null;
  falhasSeguidas: number;
  /** Já saiu o e-mail desta falha (para avisar a volta uma única vez). */
  alertado: boolean;
}

export interface EstadoToken {
  valido: boolean;
  /** null = a Meta informou que o token não vence. */
  expiraEm: string | null;
  diasRestantes: number | null;
  verificadoEm: string;
}

/** Causas passageiras: só avisam depois de N falhas seguidas. As demais avisam na primeira. */
const PASSAGEIRAS = new Set<string>(["erro_rede", "meta_indisponivel", "limite_meta"]);

type ErroMeta = { code?: number } | undefined;

/** Traduz a resposta da Meta num motivo estável. Exportada para teste. */
export function classificarRespostaSonda(http: number, corpo: unknown): MotivoSonda {
  const o = (corpo && typeof corpo === "object" ? corpo : {}) as { id?: unknown; status?: unknown; error?: ErroMeta };
  const codigo = typeof o.error?.code === "number" ? o.error.code : null;
  if (http >= 200 && http < 300 && !o.error) {
    const status = typeof o.status === "string" ? o.status.toUpperCase() : "";
    if (status === "DISCONNECTED") return "numero_desconectado";
    if (status === "BANNED") return "numero_banido";
    return "ok";
  }
  if (codigo === 190 || http === 401) return "token_invalido";
  // Código 100: "o objeto não existe ou falta permissão" — o sintoma de número movido para outra conta/app.
  if (codigo === 100 || http === 404) return "numero_inacessivel";
  if (codigo === 10 || codigo === 200 || http === 403) return "sem_permissao";
  if (codigo === 4 || codigo === 80007 || http === 429) return "limite_meta";
  if (http >= 500) return "meta_indisponivel";
  return `http_${http}`;
}

const EXPLICACAO: Record<string, string> = {
  token_invalido: "A Meta recusou o token (vencido ou revogado). Gere um token novo, teste e troque WHATSAPP_TOKEN no Coolify.",
  numero_inacessivel: "A Meta diz que o número não existe para este token. É o sintoma de número movido para outra conta ou app: confira WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TOKEN e WHATSAPP_APP_SECRET no Coolify (ver a seção de migração em docs/WHATSAPP_META_SETUP.md).",
  sem_permissao: "O token perdeu a permissão sobre o número. Confira o usuário do sistema e os ativos atribuídos na Meta.",
  numero_desconectado: "A Meta informa o número como DESCONECTADO. Confira o número no Gerenciador do WhatsApp.",
  numero_banido: "A Meta informa o número como BANIDO. Confira o Gerenciador do WhatsApp e a Central de Suporte para Empresas.",
  limite_meta: "A Meta está limitando as chamadas deste app há várias verificações seguidas.",
  meta_indisponivel: "A Meta está respondendo com erro de servidor há várias verificações seguidas.",
  erro_rede: "O servidor não consegue chegar à Meta (rede ou DNS) há várias verificações seguidas.",
};

function lerSonda(value: string | null | undefined): EstadoSonda | null {
  if (!value) return null;
  try {
    const o = JSON.parse(value);
    return o && typeof o === "object" && typeof o.ok === "boolean" && typeof o.verificadoEm === "string" ? o as EstadoSonda : null;
  } catch {
    return null;
  }
}

export async function lerEstadoSonda(db: PrismaClient): Promise<EstadoSonda | null> {
  const row = await db.systemState.findUnique({ where: { key: SONDA_KEY } });
  return lerSonda(row?.value);
}

export async function lerEstadoToken(db: PrismaClient): Promise<EstadoToken | null> {
  const row = await db.systemState.findUnique({ where: { key: TOKEN_KEY } });
  if (!row?.value) return null;
  try {
    const o = JSON.parse(row.value);
    return o && typeof o === "object" && typeof o.verificadoEm === "string" ? o as EstadoToken : null;
  } catch {
    return null;
  }
}

/**
 * Situação resumida para /api/health (pública): sem motivo, sem número, sem data. "nao_verificado" quando
 * nunca sondou ou a última sondagem ficou velha (3 intervalos, mínimo 60 min).
 */
export function situacaoPublicaWhatsapp(estado: EstadoSonda | null, agora: Date = new Date()): "nao_configurado" | "nao_verificado" | "ok" | "falha" {
  if (!whatsappConfigurado()) return "nao_configurado";
  if (!estado) return "nao_verificado";
  const idadeMin = (agora.getTime() - Date.parse(estado.verificadoEm)) / 60000;
  if (!Number.isFinite(idadeMin) || idadeMin > Math.max(60, sondaIntervaloMin() * 3)) return "nao_verificado";
  return estado.ok ? "ok" : "falha";
}

async function salvar(db: PrismaClient, key: string, valor: unknown) {
  const value = JSON.stringify(valor);
  await db.systemState.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Executa uma sondagem (sem checar cadência — ver sondarWhatsappSeDevido). Sem WhatsApp configurado, null. */
export async function sondarWhatsapp(db: PrismaClient, agora: Date = new Date()): Promise<EstadoSonda | null> {
  if (!whatsappConfigurado()) return null;
  const token = process.env.WHATSAPP_TOKEN!;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID!;

  let http: number | null = null;
  let motivo: MotivoSonda;
  try {
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}?fields=id,status`, {
      method: "GET", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}` },
    });
    http = resp.status;
    motivo = classificarRespostaSonda(resp.status, await resp.json().catch(() => null));
  } catch {
    motivo = "erro_rede";
  }

  const anterior = await lerEstadoSonda(db);
  const agoraIso = agora.toISOString();
  const ok = motivo === "ok";
  const estado: EstadoSonda = ok
    ? { ok: true, motivo, http, verificadoEm: agoraIso, falhandoDesde: null, falhasSeguidas: 0, alertado: false }
    : {
        ok: false, motivo, http, verificadoEm: agoraIso,
        falhandoDesde: anterior && !anterior.ok && anterior.falhandoDesde ? anterior.falhandoDesde : agoraIso,
        falhasSeguidas: anterior && !anterior.ok ? anterior.falhasSeguidas + 1 : 1,
        alertado: !!(anterior && !anterior.ok && anterior.alertado),
      };

  if (!ok && !estado.alertado) {
    const limiar = PASSAGEIRAS.has(motivo) ? sondaFalhasParaAlerta() : 1;
    if (estado.falhasSeguidas >= limiar) {
      const r = await alertarForaDoWhatsappUmaVez(db, `whatsapp-sonda:falha:${estado.falhandoDesde}`,
        "WhatsApp parou de responder",
        `O site não está conseguindo falar com a Meta desde ${estado.falhandoDesde} (motivo: ${motivo}).\n\n` +
        `${EXPLICACAO[motivo] ?? "Confira o número e o token no Gerenciador do WhatsApp e no Coolify."}\n\n` +
        "Enquanto isso, confirmações de cadastro, respostas automáticas e entregas de pedido podem não sair. " +
        "Mensagens iniciadas pelo site nesse intervalo ficam em revisão: confira a fila em /api/internal/operations depois de corrigir.\n\n" +
        "Este aviso sai por e-mail porque o WhatsApp é justamente o que está com problema. Você recebe outro quando voltar.");
      estado.alertado = r === "enviado";
    }
  }
  if (ok && anterior && !anterior.ok && anterior.alertado) {
    await alertarForaDoWhatsappUmaVez(db, `whatsapp-sonda:ok:${agoraIso}`,
      "WhatsApp voltou a responder",
      `A Meta voltou a responder ao site em ${agoraIso}. A falha tinha começado em ${anterior.falhandoDesde} (motivo: ${anterior.motivo}).\n\n` +
      "Confira em /api/internal/operations se ficaram mensagens em revisão desse intervalo.");
  }

  await salvar(db, SONDA_KEY, estado);
  return estado;
}

/**
 * Pergunta à Meta a validade do token (1x/dia) e avisa por e-mail quando faltam poucos dias. Se a Meta
 * não responder no formato esperado, não grava nem avisa nada (melhor silêncio do que alarme falso).
 */
export async function verificarValidadeToken(db: PrismaClient, agora: Date = new Date()): Promise<EstadoToken | null> {
  if (!whatsappConfigurado()) return null;
  const token = process.env.WHATSAPP_TOKEN!;
  let dados: { is_valid?: unknown; expires_at?: unknown } | null = null;
  try {
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/debug_token?input_token=${encodeURIComponent(token)}`, {
      method: "GET", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) return null;
    const corpo = await resp.json().catch(() => null) as { data?: { is_valid?: unknown; expires_at?: unknown } } | null;
    dados = corpo?.data ?? null;
  } catch {
    return null;
  }
  if (!dados || typeof dados.expires_at !== "number" || typeof dados.is_valid !== "boolean") return null;

  const expiraMs = dados.expires_at > 0 ? dados.expires_at * 1000 : null;
  const estado: EstadoToken = {
    valido: dados.is_valid,
    expiraEm: expiraMs ? new Date(expiraMs).toISOString() : null,
    diasRestantes: expiraMs ? Math.floor((expiraMs - agora.getTime()) / 86400000) : null,
    verificadoEm: agora.toISOString(),
  };
  await salvar(db, TOKEN_KEY, estado);

  if (estado.expiraEm && estado.diasRestantes !== null && estado.diasRestantes <= tokenDiasAviso()) {
    // Duas faixas: o primeiro aviso e, com 2 dias ou menos, um segundo. Cada faixa sai uma vez por vencimento.
    const faixa = estado.diasRestantes <= 2 ? "urgente" : "aviso";
    const dia = estado.expiraEm.slice(0, 10);
    await alertarForaDoWhatsappUmaVez(db, `whatsapp-token:${dia}:${faixa}`,
      estado.diasRestantes < 0 ? "O token do WhatsApp venceu" : `O token do WhatsApp vence em ${estado.diasRestantes} dia(s)`,
      `A Meta informa que o token usado pelo site vence em ${dia}.\n\n` +
      "Sem token válido, o site recebe mensagens mas não responde: confirmações de cadastro e entregas de pedido param.\n\n" +
      "Gere um token novo do usuário do sistema, teste e troque WHATSAPP_TOKEN no Coolify antes dessa data.");
  }
  return estado;
}

/** Reserva atômica "no máximo uma vez a cada N ms" (mesmo padrão do monitor de qualidade). */
async function reservar(db: PrismaClient, key: string, intervaloMs: number, agora: Date): Promise<boolean> {
  const corte = new Date(agora.getTime() - intervaloMs).toISOString();
  await db.systemState.createMany({ data: [{ key, value: SENTINELA }], skipDuplicates: true });
  const reserva = await db.systemState.updateMany({ where: { key, value: { lt: corte } }, data: { value: agora.toISOString() } });
  return reserva.count > 0;
}

/**
 * Chamada pelo worker a cada minuto: sonda no intervalo configurado e confere o token 1x/dia. Nunca lança —
 * a vigilância não pode derrubar o worker.
 */
export async function sondarWhatsappSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<{ sondou: boolean; conferiuToken: boolean }> {
  const resultado = { sondou: false, conferiuToken: false };
  if (!whatsappConfigurado()) return resultado;
  try {
    // 30 s de folga: o agendador dispara de minuto em minuto e não pode perder a vez por alguns segundos.
    if (await reservar(db, SONDA_RUN_KEY, sondaIntervaloMin() * 60000 - 30000, agora)) {
      await sondarWhatsapp(db, agora);
      resultado.sondou = true;
    }
  } catch { /* próxima execução tenta de novo */ }
  try {
    if (await reservar(db, TOKEN_RUN_KEY, 86400000 - 30000, agora)) {
      await verificarValidadeToken(db, agora);
      resultado.conferiuToken = true;
    }
  } catch { /* idem */ }
  return resultado;
}
