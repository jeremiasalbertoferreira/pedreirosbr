/**
 * Recrutamento automático do candidato (fase 17) — ATRÁS DE FLAG, por um número SEPARADO.
 *
 * Regras invioláveis:
 *  - NUNCA usa o número oficial (WHATSAPP_PHONE_NUMBER_ID) para falar com candidato. Sem o número de
 *    recrutamento (WHATSAPP_RECRUTAMENTO_PHONE_NUMBER_ID, diferente do oficial), NADA é enviado — ver
 *    numeroRecrutamento/enviarConviteRecrutamento.
 *  - Uma tentativa por candidato, para sempre: dedup por placeId E por telefone (HMAC), inclusive entre
 *    pedidos diferentes (tabela durável RecrutamentoContato, que sobrevive à limpeza de 30 dias).
 *  - Respeita opt-out (SAIR): quem saiu nunca mais recebe nada.
 *  - Nenhum dado do cliente no convite além de serviço e Cidade/UF; nunca o telefone do cliente.
 *  - Só contata candidato ligado a um pedido AINDA ABERTO, sem profissional e não nominal-restrito; teto
 *    diário e janela de horário (Brasília) aplicados NO ENVIO.
 *
 * Tudo fail-safe: nunca lança para o worker/webhook. Rede sempre pelos envios de whatsapp.ts (mocados em teste).
 */
import { createHmac, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { normalizarWhatsApp, canonicoWhatsApp, limitar } from "../public-request";
import { registrarEventoNegocio } from "../metricas/eventos";
import { SITE_URL } from "../../oficios";
import {
  enviarConviteRecrutamento, enviarMensagemTextoRecrutamento,
} from "../whatsapp";
import {
  recrutamentoAtivo, recrutamentoHabilitado, numeroRecrutamento,
  recrutamentoMaxDia, recrutamentoHorario, recrutamentoMotivoDesligado,
} from "./config";
import { captacaoAindaValida, nomeServico } from "./index";

// --------------------------------------------------------------------------
// Pseudônimo do telefone (HMAC) — nunca guardamos o telefone em claro no opt-out/dedup durável.
// --------------------------------------------------------------------------
const SALT_KEY = "recrutamento:pseudonimo-salt";
let saltCache: string | null = null; // sal do SystemState em cache (só quando não há segredo no env)

/** Segredo do HMAC: RETENCAO_PSEUDONIMO_SEGREDO (o mesmo da retenção) ou um sal estável no SystemState. */
async function segredoHash(): Promise<string> {
  const env = (process.env.RETENCAO_PSEUDONIMO_SEGREDO ?? "").trim();
  if (env) return env;
  if (saltCache) return saltCache;
  await prisma.systemState.createMany({ data: [{ key: SALT_KEY, value: randomBytes(32).toString("hex") }], skipDuplicates: true });
  const row = await prisma.systemState.findUnique({ where: { key: SALT_KEY } });
  saltCache = row?.value ?? "pedreirosbr-recrutamento";
  return saltCache;
}

/** HMAC-SHA256 do telefone normalizado (DDD + número). Estável e não reversível; nunca o número em claro. */
export async function hashTelefone(whatsapp: string): Promise<string> {
  const n = normalizarWhatsApp(whatsapp) ?? String(whatsapp ?? "");
  return createHmac("sha256", await segredoHash()).update(n).digest("hex");
}

// --------------------------------------------------------------------------
// Horário/dia em America/Sao_Paulo (sem DST no Brasil desde 2019; usamos Intl para robustez).
// --------------------------------------------------------------------------
function partesBRT(d: Date) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(d)) p[x.type] = x.value;
  return { hora: Number(p.hour) % 24, min: Number(p.minute), seg: Number(p.second) };
}

/** Instante (UTC) correspondente a 00:00 de hoje em Brasília. */
function inicioDoDiaBRT(d: Date): Date {
  const { hora, min, seg } = partesBRT(d);
  return new Date(d.getTime() - (hora * 3600 + min * 60 + seg) * 1000);
}

/** Está dentro da janela [inicio, fim) de Brasília? */
function dentroDoHorario(d: Date, inicio: number, fim: number): boolean {
  const h = partesBRT(d).hora;
  return h >= inicio && h < fim;
}

/** Próxima abertura da janela a partir de `d`: hoje às `inicio` se ainda não começou; senão amanhã às `inicio`. */
function proximaAberturaBRT(d: Date, inicio: number): Date {
  const h = partesBRT(d).hora;
  const base = inicioDoDiaBRT(d).getTime();
  if (h < inicio) return new Date(base + inicio * 3600000);
  return new Date(base + 24 * 3600000 + inicio * 3600000);
}

// --------------------------------------------------------------------------
// Dedup/opt-out durável (RecrutamentoContato) — sobrevive à limpeza de 30 dias.
// --------------------------------------------------------------------------
type Registro = { telefoneHash: string; placeId: string | null; contatadoEm: Date | null; optOut: boolean };

/** Já contatado (contatadoEm) OU opt-out, por telefone (hash) OU por placeId. Devolve o registro ou null. */
async function jaRegistrado(placeId: string | null, telefoneHash: string): Promise<Registro | null> {
  const byHash = await prisma.recrutamentoContato.findUnique({ where: { telefoneHash } });
  if (byHash && (byHash.optOut || byHash.contatadoEm)) return byHash;
  if (placeId) {
    const byPlace = await prisma.recrutamentoContato.findFirst({ where: { placeId } });
    if (byPlace && (byPlace.optOut || byPlace.contatadoEm)) return byPlace;
  }
  return null;
}

/** Marca a única tentativa de convite (contatadoEm). Idempotente por telefoneHash. */
async function marcarContatado(telefoneHash: string, placeId: string | null): Promise<void> {
  await prisma.recrutamentoContato.upsert({
    where: { telefoneHash },
    create: { telefoneHash, placeId, contatadoEm: new Date() },
    update: { contatadoEm: new Date(), ...(placeId ? { placeId } : {}) },
  }).catch(() => {});
}

/** Registra o opt-out durável (SAIR). Nunca guarda o telefone em claro. */
export async function registrarOptOut(whatsapp: string, placeId: string | null = null, telefoneHash?: string): Promise<void> {
  const h = telefoneHash ?? await hashTelefone(whatsapp);
  await prisma.recrutamentoContato.upsert({
    where: { telefoneHash: h },
    create: { telefoneHash: h, placeId, optOut: true },
    update: { optOut: true, ...(placeId ? { placeId } : {}) },
  }).catch(() => {});
}

/** Convites efetivamente enviados hoje (dia de Brasília): base do teto diário. */
async function contadoHoje(agora: Date): Promise<number> {
  return prisma.recrutamentoContato.count({ where: { contatadoEm: { gte: inicioDoDiaBRT(agora) } } });
}

/** Estado do recrutamento para o painel (fase 17): ligado/desligado e por quê, convites hoje e teto. */
export async function estadoRecrutamento(): Promise<{ ligado: boolean; motivo: "flag" | "recrutamento_sem_numero" | null; max: number; hoje: number }> {
  const motivo = recrutamentoMotivoDesligado();
  const max = recrutamentoMaxDia();
  const hoje = await contadoHoje(new Date()).catch(() => 0);
  return { ligado: motivo === null, motivo, max, hoje };
}

function ev(tipo: Parameters<typeof registrarEventoNegocio>[0]["tipo"], motivo: string | undefined, cand: { territorySlug: string; servico: string; leadId: string | null }) {
  return registrarEventoNegocio({ tipo, territorySlug: cand.territorySlug, leadId: cand.leadId, dados: { servico: cand.servico, ...(motivo ? { motivo } : {}) } }).catch(() => {});
}

// --------------------------------------------------------------------------
// Envio (chamado pelo outbox ao drenar um job RECRUTAMENTO). Todas as travas NO ENVIO.
// --------------------------------------------------------------------------
export type ResultadoRecrutamento =
  | { tipo: "enviado"; messageId?: string }
  | { tipo: "falhou" }
  | { tipo: "adiar"; ate: Date }
  | { tipo: "descartar"; motivo: string };

export async function enviarRecrutamento(candidatoId: string, agora: Date = new Date()): Promise<ResultadoRecrutamento> {
  try {
    // Trava: só com flag ligada E número separado configurado (nunca o oficial).
    if (!recrutamentoAtivo()) return { tipo: "descartar", motivo: recrutamentoMotivoDesligado() ?? "flag" };
    const cand = await prisma.candidatoCaptacao.findUnique({ where: { id: candidatoId } });
    if (!cand || cand.status !== "sugerido" || !cand.telefone) return { tipo: "descartar", motivo: "candidato_invalido" };
    // Pedido ainda aberto, sem profissional e não nominal-restrito (revalidado no momento do envio).
    if (!cand.leadId || !(await captacaoAindaValida(cand.leadId))) { await ev("recrutamento_pulado", "pedido_resolvido", cand); return { tipo: "descartar", motivo: "pedido_resolvido" }; }
    const telefoneHash = await hashTelefone(cand.telefone);
    // Uma tentativa por candidato, para sempre (placeId E telefone, entre pedidos) + opt-out.
    const bloqueio = await jaRegistrado(cand.placeId, telefoneHash);
    if (bloqueio) { const m = bloqueio.optOut ? "opt_out" : "dedup"; await ev("recrutamento_pulado", m, cand); return { tipo: "descartar", motivo: m }; }
    // Nunca o telefone do operador nem de profissional já cadastrado.
    const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
    if (operador && cand.telefone === operador) { await ev("recrutamento_pulado", "operador", cand); return { tipo: "descartar", motivo: "operador" }; }
    if (await prisma.professional.findUnique({ where: { whatsapp: cand.telefone }, select: { id: true } })) { await ev("recrutamento_pulado", "ja_profissional", cand); return { tipo: "descartar", motivo: "ja_profissional" }; }
    // Janela de horário (Brasília): fora dela fica para a próxima janela, sem perder.
    const { inicio, fim } = recrutamentoHorario();
    if (!dentroDoHorario(agora, inicio, fim)) { await ev("recrutamento_pulado", "horario", cand); return { tipo: "adiar", ate: proximaAberturaBRT(agora, inicio) }; }
    // Teto diário aplicado no envio: estourou → espera a próxima janela (amanhã).
    if (await contadoHoje(agora) >= recrutamentoMaxDia()) {
      await ev("recrutamento_pulado", "teto", cand);
      return { tipo: "adiar", ate: new Date(inicioDoDiaBRT(agora).getTime() + 24 * 3600000 + inicio * 3600000) };
    }
    // Envia o convite SEMPRE pelo número de recrutamento (nunca o oficial). Uma única tentativa.
    const servico = nomeServico(cand.servico);
    const cidadeUf = `${cand.cidade}/${cand.uf}`;
    const envio = await enviarConviteRecrutamento(cand.telefone, servico, cidadeUf);
    // Registra a tentativa ÚNICA (sucesso OU falha): nunca reenvia após falha da Meta.
    await marcarContatado(telefoneHash, cand.placeId);
    await prisma.candidatoCaptacao.updateMany({ where: { id: cand.id, status: "sugerido" }, data: { status: "convidado" } });
    if (envio.ok && envio.messageId) { await ev("recrutamento_enviado", undefined, cand); return { tipo: "enviado", messageId: envio.messageId }; }
    await ev("recrutamento_falhou", envio.motivo, cand);
    return { tipo: "falhou" };
  } catch {
    console.error("[recrutamento] envio falhou; sem retentativa");
    return { tipo: "descartar", motivo: "erro" };
  }
}

// --------------------------------------------------------------------------
// Enfileiramento (worker): candidatos sugeridos de pedidos abertos → jobs recrut:cand:<id>.
// --------------------------------------------------------------------------
export async function enfileirarRecrutamentoPendente(limite = 200): Promise<{ enfileirados: number }> {
  if (!recrutamentoHabilitado() || !numeroRecrutamento()) return { enfileirados: 0 };
  const cands = await prisma.candidatoCaptacao.findMany({
    where: { status: "sugerido", telefone: { not: "" } }, orderBy: { createdAt: "asc" }, take: limite,
  }).catch(() => []);
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  let enfileirados = 0;
  for (const c of cands) {
    try {
      if (!c.leadId || !(await captacaoAindaValida(c.leadId))) continue;
      if (operador && c.telefone === operador) continue;
      const telefoneHash = await hashTelefone(c.telefone);
      if (await jaRegistrado(c.placeId, telefoneHash)) continue;
      if (await prisma.professional.findUnique({ where: { whatsapp: c.telefone }, select: { id: true } })) continue;
      const r = await prisma.outboundMessage.createMany({
        skipDuplicates: true,
        data: [{ key: `recrut:cand:${c.id}`, recipient: c.telefone, kind: "RECRUTAMENTO", payload: { candidatoId: c.id, leadId: c.leadId } }],
      });
      if (r.count) { enfileirados++; await ev("recrutamento_enfileirado", undefined, c); }
    } catch { console.error("[recrutamento] não foi possível enfileirar um candidato"); }
  }
  return { enfileirados };
}

// --------------------------------------------------------------------------
// Entrada pelo número de recrutamento (onboarding) — ISOLADA do número oficial.
// --------------------------------------------------------------------------
const SAIDA_RE = /^(sair|parar|nao quero|nao|cancelar|pare|parar pedidos)[\s!.]*$/;

/** Link de cadastro com pré-preenchimento (ref/cidade/servico). O ref é o código do candidato (sem id/PII). */
export function linkCadastro(p: { ref?: string; cidade?: string; servico?: string }): string {
  const qs = new URLSearchParams();
  if (p.ref) qs.set("ref", p.ref);
  if (p.cidade) qs.set("cidade", p.cidade);
  if (p.servico) qs.set("servico", p.servico);
  const q = qs.toString();
  return `${SITE_URL}/para-pedreiros${q ? `?${q}` : ""}`;
}

function textoConviteLink(link: string): string {
  return `Que bom! Faça seu cadastro grátis aqui: ${link} — leva poucos minutos. ` +
    `Depois de cadastrado e com o WhatsApp verificado, você recebe os pedidos de clientes da sua região pelo WhatsApp do PedreirosBR. ` +
    `Para não receber mais mensagens daqui, responda SAIR.`;
}

/**
 * Processa uma mensagem recebida NO NÚMERO DE RECRUTAMENTO. Fluxo ISOLADO: nunca executa comandos do
 * número oficial (QUERO, CONTATADO, painel, cobrança…). `texto` já vem resolvido (texto livre, botão ou
 * interactive). SAIR é registrado sempre; as respostas automáticas só saem com o número configurado e
 * dentro do anti-laço (máx. 3 por telefone / 24 h; desconhecido no máx. 1 / 24 h). Nunca lança.
 */
export async function processarRespostaRecrutamento(de: string, texto: string): Promise<void> {
  try {
    const nacional = canonicoWhatsApp(de.slice(2));
    const norm = (texto || "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
    const telefoneHash = await hashTelefone(nacional);
    const cand = await prisma.candidatoCaptacao.findFirst({ where: { telefone: nacional }, orderBy: { updatedAt: "desc" } });

    if (SAIDA_RE.test(norm)) {
      await registrarOptOut(nacional, cand?.placeId ?? null, telefoneHash); // SAIR é registrado SEMPRE
      if (cand) await prisma.candidatoCaptacao.updateMany({ where: { telefone: nacional, status: { in: ["sugerido", "contatado", "convidado", "interessado"] } }, data: { status: "saiu" } });
      await registrarEventoNegocio({ tipo: "recrutamento_optout", territorySlug: cand?.territorySlug ?? null }).catch(() => {});
      if (numeroRecrutamento() && await limitar(`recrut-reply:${telefoneHash}`, 3, 1440)) {
        await enviarMensagemTextoRecrutamento(de, "Pronto, você não vai mais receber mensagens do PedreirosBR por este número.").catch(() => {});
      }
      return;
    }

    // SIM ou qualquer outra mensagem → responde com o link de cadastro (a janela está aberta pela entrada).
    if (!numeroRecrutamento()) return; // sem número, não responde (SAIR já foi tratado acima)
    if (cand && cand.telefone) {
      await prisma.candidatoCaptacao.updateMany({ where: { telefone: nacional, status: { in: ["sugerido", "contatado", "convidado"] } }, data: { status: "interessado" } });
      if (!(await limitar(`recrut-reply:${telefoneHash}`, 3, 1440))) return;
      const link = linkCadastro({ ref: cand.codigo, cidade: cand.territorySlug, servico: cand.servico });
      await enviarMensagemTextoRecrutamento(de, textoConviteLink(link)).catch(() => {});
    } else {
      // Remetente desconhecido (não é candidato): link sem pré-preenchimento, no máximo 1 por 24 h.
      if (!(await limitar(`recrut-unknown:${telefoneHash}`, 1, 1440))) return;
      await enviarMensagemTextoRecrutamento(de, textoConviteLink(linkCadastro({}))).catch(() => {});
    }
  } catch {
    console.error("[recrutamento] resposta no número de recrutamento não processada");
  }
}

/**
 * Callbacks de status (statuses) do NÚMERO DE RECRUTAMENTO: uma falha marca o job em REVIEW (sem retentar).
 * Não confunde com o número oficial (registrarEntregas cuida do oficial). Nunca lança.
 */
export async function registrarStatusRecrutamento(payload: unknown): Promise<void> {
  const recruit = numeroRecrutamento();
  if (!recruit) return;
  const body = payload as { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; statuses?: { id?: string; status?: string }[] } }[] }[] };
  for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
    if (c.value?.metadata?.phone_number_id !== recruit) continue;
    for (const s of c.value?.statuses ?? []) {
      if (typeof s.id !== "string" || s.status !== "failed") continue;
      const job = await prisma.outboundMessage.findUnique({ where: { messageId: s.id } }).catch(() => null);
      if (job && job.kind === "RECRUTAMENTO") {
        await prisma.outboundMessage.updateMany({ where: { key: job.key, state: { not: "REVIEW" } }, data: { state: "REVIEW" } }).catch(() => {});
      }
    }
  }
}
