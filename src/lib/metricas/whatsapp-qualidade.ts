/**
 * Monitor de qualidade do WhatsApp (fase 7) — WABA própria do PedreirosBR.
 *
 * Rotina diária no worker: consulta a Graph API do número (quality_rating, messaging_limit_tier, status)
 * e dos modelos da WABA (name, status, category). Grava o estado em SystemState; quando MUDA de estado,
 * avisa o operador (canal de aviso existente, via outbox) e deixa a informação no painel. Nunca repete o
 * mesmo aviso: só dispara na mudança.
 *
 * Disjuntor de mensagens NÃO transacionais: qualidade RED (ou a flag `whatsapp:qualidade:disjuntor` ligada
 * em SystemState pelo operador) suspende as mensagens INICIADAS pela empresa que não são resposta nem
 * transação — D+14 "fechou?", convites e avisos de marketing. NÃO afeta oferta de pedido, entrega de
 * contato nem cobrança: dinheiro e atendimento continuam. YELLOW só gera alerta, não suspende.
 *
 * Toda a rede é feita por fetch e nos testes é simulada: jamais chamamos a Meta de verdade.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { normalizarWhatsApp } from "../public-request";
import { whatsappConfigurado, paraFormatoInternacional } from "../whatsapp";
import { janelaAberta } from "../contato-whatsapp";
import { alertarForaDoWhatsappUmaVez } from "../alerta-externo";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

const GRAPH_VERSION = "v21.0";
export const QUALIDADE_KEY = "whatsapp:qualidade";
export const MODELOS_KEY = "whatsapp:modelos";
export const QUALIDADE_DISJUNTOR_KEY = "whatsapp:qualidade:disjuntor";
export const QUALIDADE_RUN_KEY = "whatsapp:qualidade:lastRunAt";
const SENTINELA = "1970-01-01T00:00:00.000Z";

/** WABA própria do PedreirosBR. Env opcional com padrão fixo (id informado pelo dono). */
export function wabaId(env: Env = process.env): string {
  const v = (env.WHATSAPP_WABA_ID ?? "").trim();
  return v || "1607116050902503";
}

export interface EstadoQualidade {
  qualidade: string; // GREEN | YELLOW | RED | UNKNOWN
  tier: string;      // messaging_limit_tier
  status: string;    // CONNECTED | FLAGGED | RESTRICTED | ...
  verificadoEm: string;
}
export interface EstadoModelo { name: string; status: string; category: string }

// Cache de processo (igual ao disjuntor da cobrança): a última decisão conhecida de suspensão.
let cacheSuspenso = false;

function lerBool(value: string | null | undefined): boolean {
  if (!value) return false;
  try { const o = JSON.parse(value); return o?.ligado === true; } catch { return false; }
}
function lerEstado(value: string | null | undefined): EstadoQualidade | null {
  if (!value) return null;
  try { const o = JSON.parse(value); return typeof o?.qualidade === "string" ? o : null; } catch { return null; }
}

/** RED suspende? Decisão a partir do estado guardado e da flag do operador. */
function suspensoPor(estado: EstadoQualidade | null, flag: boolean): boolean {
  return flag || estado?.qualidade === "RED";
}

/** Decisão SÍNCRONA: mensagens não transacionais estão suspensas agora? (cache de processo). */
export function mensagensNaoTransacionaisSuspensas(): boolean {
  return cacheSuspenso;
}

/** Recarrega o cache de suspensão do SystemState. Fail-safe: erro mantém o último valor conhecido. */
export async function carregarQualidadeWhatsapp(db: Db): Promise<boolean> {
  try {
    const [q, f] = await Promise.all([
      db.systemState.findUnique({ where: { key: QUALIDADE_KEY } }),
      db.systemState.findUnique({ where: { key: QUALIDADE_DISJUNTOR_KEY } }),
    ]);
    cacheSuspenso = suspensoPor(lerEstado(q?.value), lerBool(f?.value));
  } catch { /* mantém o último estado: erro de banco não religa envios sozinho */ }
  return cacheSuspenso;
}

/** Estado atual para o painel/diagnóstico (lê SystemState). */
export async function estadoQualidadeWhatsapp(db: Db): Promise<{ qualidade: EstadoQualidade | null; modelos: EstadoModelo[]; disjuntorManual: boolean; suspenso: boolean }> {
  const [q, m, f] = await Promise.all([
    db.systemState.findUnique({ where: { key: QUALIDADE_KEY } }),
    db.systemState.findUnique({ where: { key: MODELOS_KEY } }),
    db.systemState.findUnique({ where: { key: QUALIDADE_DISJUNTOR_KEY } }),
  ]);
  const qualidade = lerEstado(q?.value);
  let modelos: EstadoModelo[] = [];
  try { const o = m?.value ? JSON.parse(m.value) : null; if (Array.isArray(o?.modelos)) modelos = o.modelos; } catch { /* ignora */ }
  const disjuntorManual = lerBool(f?.value);
  return { qualidade, modelos, disjuntorManual, suspenso: suspensoPor(qualidade, disjuntorManual) };
}

/** Liga/desliga o disjuntor manual de qualidade (operador). Atualiza o cache de processo. */
export async function definirDisjuntorQualidade(db: Db, ligado: boolean, por: string): Promise<void> {
  const value = JSON.stringify({ ligado, por: por.slice(0, 80), em: new Date().toISOString() });
  await db.systemState.upsert({ where: { key: QUALIDADE_DISJUNTOR_KEY }, create: { key: QUALIDADE_DISJUNTOR_KEY, value }, update: { value } });
  await carregarQualidadeWhatsapp(db);
}

async function grafo(path: string, token: string): Promise<unknown | null> {
  try {
    const resp = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`, {
      method: "GET", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) return null;
    return await resp.json().catch(() => null);
  } catch {
    return null;
  }
}

/** Aviso ao operador (canal existente, via outbox TEXT). Fora da janela a Meta recusa texto livre: o
 *  envio vai a REVIEW, mas o painel guarda o estado — o painel é o registro durável do alerta. */
async function avisarOperador(db: Db, chave: string, texto: string) {
  // Cópia por e-mail (se configurado), uma vez por chave: fora da janela de 24 h do operador o aviso pelo
  // WhatsApp nem é enfileirado, e estes avisos falam justamente da saúde do WhatsApp. Texto sem dado pessoal.
  await alertarForaDoWhatsappUmaVez(db, chave, "Mudança no WhatsApp", texto);
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  if (!operador) return;
  // Mensagem INICIADA pela empresa e NÃO transacional: fora da janela de 24 h a Meta recusa texto livre.
  // Só enfileira se a janela do operador estiver aberta; caso contrário o painel é o registro durável.
  if (!(await janelaAberta(db, paraFormatoInternacional(operador)))) return;
  await db.outboundMessage.createMany({ skipDuplicates: true, data: [{
    key: chave, recipient: operador, kind: "TEXT", payload: { text: texto },
  }] }).catch(() => {});
}

/** Resumo curto dos modelos problemáticos (PAUSED/DISABLED/REJECTED). */
function modelosProblema(modelos: EstadoModelo[]): EstadoModelo[] {
  return modelos.filter(m => ["PAUSED", "DISABLED", "REJECTED"].includes((m.status ?? "").toUpperCase()));
}

type ModeloApi = { name?: string; status?: string; category?: string };

/** Busca TODOS os modelos da WABA seguindo a paginação (paging.next), com teto de páginas. Null se falhar. */
async function buscarModelos(token: string): Promise<ModeloApi[] | null> {
  let url = `https://graph.facebook.com/${GRAPH_VERSION}/${wabaId()}/message_templates?fields=name,status,category&limit=200`;
  const todos: ModeloApi[] = [];
  for (let pagina = 0; pagina < 20 && url; pagina++) {
    try {
      const resp = await fetch(url, { method: "GET", signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}` } });
      if (!resp.ok) return pagina === 0 ? null : todos; // 1ª página falhou: não apaga o estado; páginas seguintes: usa o que veio
      const data = await resp.json().catch(() => null) as { data?: ModeloApi[]; paging?: { next?: string } } | null;
      if (!data) return pagina === 0 ? null : todos;
      for (const m of data.data ?? []) todos.push(m);
      url = typeof data.paging?.next === "string" ? data.paging.next : "";
    } catch {
      return pagina === 0 ? null : todos;
    }
  }
  return todos;
}

/**
 * Executa o monitor (sem checar cadência — ver ...SeDevido). Consulta a Graph API, grava o estado e, SÓ
 * na mudança, avisa o operador. Devolve o estado novo. Sem token configurado, não faz nada.
 */
export async function monitorarQualidadeWhatsapp(db: Db, agora: Date = new Date()): Promise<{ rodou: boolean }> {
  if (!whatsappConfigurado()) return { rodou: false };
  const token = process.env.WHATSAPP_TOKEN!;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID!;

  // 1) Número: qualidade, tier e status.
  const numero = await grafo(`${phoneId}?fields=quality_rating,messaging_limit_tier,status`, token) as
    { quality_rating?: string; messaging_limit_tier?: string; status?: string } | null;
  // 2) Modelos da WABA (todas as páginas).
  const modelosApi = await buscarModelos(token);
  const tpl = modelosApi ? { data: modelosApi } : null;

  const anteriorRow = await db.systemState.findUnique({ where: { key: QUALIDADE_KEY } });
  const anterior = lerEstado(anteriorRow?.value);
  const anteriorModelosRow = await db.systemState.findUnique({ where: { key: MODELOS_KEY } });
  let anterioresModelos: EstadoModelo[] = [];
  try { const o = anteriorModelosRow?.value ? JSON.parse(anteriorModelosRow.value) : null; if (Array.isArray(o?.modelos)) anterioresModelos = o.modelos; } catch { /* ignora */ }

  const estado: EstadoQualidade = {
    qualidade: (numero?.quality_rating ?? "UNKNOWN").toUpperCase(),
    tier: numero?.messaging_limit_tier ?? "",
    status: numero?.status ?? "",
    verificadoEm: agora.toISOString(),
  };
  const modelos: EstadoModelo[] = (tpl?.data ?? [])
    .filter(m => typeof m.name === "string")
    .map(m => ({ name: String(m.name).slice(0, 80), status: (m.status ?? "").toUpperCase(), category: (m.category ?? "").toUpperCase() }));

  // Só grava o número se a consulta respondeu (não apagar o estado por uma falha de rede).
  if (numero) {
    await db.systemState.upsert({ where: { key: QUALIDADE_KEY }, create: { key: QUALIDADE_KEY, value: JSON.stringify(estado) }, update: { value: JSON.stringify(estado) } });
  }
  if (tpl) {
    await db.systemState.upsert({ where: { key: MODELOS_KEY }, create: { key: MODELOS_KEY, value: JSON.stringify({ modelos, verificadoEm: agora.toISOString() }) }, update: { value: JSON.stringify({ modelos, verificadoEm: agora.toISOString() }) } });
  }
  // Mantém o cache de suspensão em dia (RED entra em vigor já neste tick).
  await carregarQualidadeWhatsapp(db);

  const dia = agora.toISOString().slice(0, 10);
  // Mudança de qualidade do número → aviso (uma vez por mudança, chave inclui a transição).
  if (numero && anterior?.qualidade !== estado.qualidade) {
    if (estado.qualidade === "RED") {
      await avisarOperador(db, `alert:whatsapp-qualidade:RED:${dia}`,
        "PedreirosBR — operador: a qualidade do WhatsApp caiu para VERMELHO (RED). Suspendemos automaticamente as mensagens não transacionais (D+14, convites, avisos). Ofertas de pedido, entrega de contato e cobrança continuam. Reduza o volume e verifique na Meta.");
    } else if (estado.qualidade === "YELLOW") {
      await avisarOperador(db, `alert:whatsapp-qualidade:YELLOW:${dia}`,
        "PedreirosBR — operador: a qualidade do WhatsApp está AMARELA (YELLOW). Apenas um alerta; nada foi suspenso. Acompanhe o volume e a taxa de bloqueios.");
    } else if (estado.qualidade === "GREEN" && (anterior?.qualidade === "RED" || anterior?.qualidade === "YELLOW")) {
      await avisarOperador(db, `alert:whatsapp-qualidade:GREEN:${dia}`,
        "PedreirosBR — operador: a qualidade do WhatsApp voltou ao VERDE (GREEN). As mensagens não transacionais voltam ao normal.");
    }
  }
  // Mudança no status do número (ex.: FLAGGED/RESTRICTED) e recuperação para CONNECTED.
  if (numero && anterior && anterior.status !== estado.status) {
    if (!["CONNECTED", ""].includes(estado.status)) {
      await avisarOperador(db, `alert:whatsapp-status:${estado.status}:${dia}`,
        `PedreirosBR — operador: o status do número de WhatsApp mudou para ${estado.status}. Verifique na Meta Business Suite.`);
    } else if (estado.status === "CONNECTED" && !["CONNECTED", ""].includes(anterior.status)) {
      await avisarOperador(db, `alert:whatsapp-status:CONNECTED:${dia}`,
        "PedreirosBR — operador: o status do número de WhatsApp voltou a CONNECTED.");
    }
  }
  // Mudança de tier de mensagens (limite diário de conversas iniciadas pela empresa).
  if (numero && anterior && anterior.tier && estado.tier && anterior.tier !== estado.tier) {
    await avisarOperador(db, `alert:whatsapp-tier:${estado.tier}:${dia}`,
      `PedreirosBR — operador: o limite de mensagens do WhatsApp mudou (tier ${anterior.tier} → ${estado.tier}). Verifique na Meta.`);
  }
  // Modelos reclassificados/pausados/desabilitados/rejeitados (comparado ao estado anterior).
  if (tpl) {
    const antesMap = new Map(anterioresModelos.map(m => [m.name, m]));
    const novosProblemas = modelosProblema(modelos).filter(m => {
      const antes = antesMap.get(m.name);
      return !antes || antes.status !== m.status;
    });
    const reclassificados = modelos.filter(m => {
      const antes = antesMap.get(m.name);
      return antes && antes.category && m.category && antes.category !== m.category;
    });
    const nomes = [...new Set([...novosProblemas.map(m => `${m.name} (${m.status})`), ...reclassificados.map(m => `${m.name} (categoria ${m.category})`)])];
    if (nomes.length) {
      await avisarOperador(db, `alert:whatsapp-modelos:${dia}`,
        `PedreirosBR — operador: modelos de WhatsApp mudaram de estado: ${nomes.slice(0, 10).join("; ")}. Verifique na Meta; um modelo pausado/rejeitado não envia fora da janela de 24 h.`);
    }
  }
  return { rodou: true };
}

/**
 * Roda o monitor no máximo UMA vez por dia (reserva atômica igual à retenção LGPD). Em falha devolve a
 * marca ao passado para retomar no mesmo dia. Nunca lança para o worker.
 */
export async function monitorarQualidadeWhatsappSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<{ rodou: boolean }> {
  if (!whatsappConfigurado()) return { rodou: false };
  const corte = new Date(agora.getTime() - 86400000).toISOString();
  const agoraIso = agora.toISOString();
  await db.systemState.createMany({ data: [{ key: QUALIDADE_RUN_KEY, value: SENTINELA }], skipDuplicates: true });
  const reserva = await db.systemState.updateMany({ where: { key: QUALIDADE_RUN_KEY, value: { lt: corte } }, data: { value: agoraIso } });
  if (!reserva.count) return { rodou: false };
  try {
    return await monitorarQualidadeWhatsapp(db, agora);
  } catch {
    await db.systemState.updateMany({ where: { key: QUALIDADE_RUN_KEY, value: agoraIso }, data: { value: SENTINELA } }).catch(() => {});
    return { rodou: false };
  }
}
