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
import { Prisma } from "@prisma/client";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { normalizarWhatsApp, canonicoWhatsApp, limitar } from "../public-request";
import { registrarEventoNegocio } from "../metricas/eventos";
import { SITE_URL } from "../../oficios";
import { numerosRecrutamento } from "../whatsapp-transicao";
import {
  enviarConviteRecrutamento, enviarMensagemTextoRecrutamento,
} from "../whatsapp";
import {
  recrutamentoAtivo, recrutamentoHabilitado, numeroRecrutamento,
  recrutamentoMaxDia, recrutamentoHorario, recrutamentoMotivoDesligado,
} from "./config";
import { ehRespostaAutomaticaWhatsapp } from "./resposta-auto";

/** Janela (ms) para considerar duas mensagens seguidas uma "rajada" típica de autoresponder (fase 22). */
const RAJADA_MS = 2_000;
import { nomeServico, pedidoAbertoParaRecrutamento, candidatoTerminalExiste, novoConviteToken, CAPTACAO_RETENCAO_DIAS } from "./index";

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

/**
 * Reserva ATÔMICA da única tentativa, ANTES de chamar a Meta (B1): grava `contatadoEm` por `telefoneHash`
 * (chave primária) com `create` — se outro job já reservou o mesmo telefone, o `create` conflita (P2002) e
 * devolve `false` (não envia). Assim dois jobs com o mesmo telefone nunca enviam em paralelo, e a tentativa
 * fica registrada mesmo que a chamada à Meta falhe ou dê timeout depois (nunca reenvia). Lança só em erro
 * inesperado (o chamador trata). Devolve `true` quando reservou agora.
 */
async function reservarTentativa(telefoneHash: string, placeId: string | null): Promise<boolean> {
  try {
    await prisma.recrutamentoContato.create({ data: { telefoneHash, placeId, contatadoEm: new Date() } });
    return true;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false; // já reservado
    throw e;
  }
}

/**
 * Registra o opt-out durável (SAIR). Nunca guarda o telefone em claro. NÃO engole erro: o chamador só
 * confirma a saída ao usuário depois que isto resolve (uma falha propaga e o webhook pode retentar).
 */
export async function registrarOptOut(whatsapp: string, placeId: string | null = null, telefoneHash?: string): Promise<void> {
  const h = telefoneHash ?? await hashTelefone(whatsapp);
  await prisma.recrutamentoContato.upsert({
    where: { telefoneHash: h },
    create: { telefoneHash: h, placeId, optOut: true },
    update: { optOut: true, ...(placeId ? { placeId } : {}) },
  });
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
    // Retenção (B5): conteúdo do Google vencido (obtido há mais de 30 dias) não vai mesmo que a limpeza
    // tenha falhado — nunca envia dado antigo do Places.
    const obtido = cand.conteudoObtidoEm ?? cand.createdAt;
    if (Date.now() - obtido.getTime() > CAPTACAO_RETENCAO_DIAS * 86400000) { await ev("recrutamento_pulado", "vencido", cand); return { tipo: "descartar", motivo: "vencido" }; }
    // Pedido AINDA ABERTO, aguardando profissional, não nominal/próprio (validação estrita; em dúvida defere).
    if (!cand.leadId || !(await pedidoAbertoParaRecrutamento(cand.leadId))) { await ev("recrutamento_pulado", "pedido_resolvido", cand); return { tipo: "descartar", motivo: "pedido_resolvido" }; }
    const telefoneHash = await hashTelefone(cand.telefone);
    // Uma tentativa por candidato, para sempre (placeId E telefone, entre pedidos) + opt-out.
    const bloqueio = await jaRegistrado(cand.placeId, telefoneHash);
    if (bloqueio) { const m = bloqueio.optOut ? "opt_out" : "dedup"; await ev("recrutamento_pulado", m, cand); return { tipo: "descartar", motivo: m }; }
    // Exclusões do ranking replicadas: outra linha recusou/cadastrado/saiu com o mesmo placeId OU telefone.
    if (await candidatoTerminalExiste(cand.placeId, cand.telefone)) { await ev("recrutamento_pulado", "terminal", cand); return { tipo: "descartar", motivo: "terminal" }; }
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
    // RESERVA ATÔMICA da tentativa ANTES de chamar a Meta (B1): fecha corrida de dois jobs com o mesmo
    // telefone e garante registro durável mesmo se a Meta falhar/der timeout depois (nunca reenvia).
    if (!(await reservarTentativa(telefoneHash, cand.placeId))) { await ev("recrutamento_pulado", "dedup", cand); return { tipo: "descartar", motivo: "dedup" }; }
    // Gera a credencial de convite (uso único, alta entropia) e grava no candidato antes de enviar o link.
    const conviteToken = novoConviteToken();
    await prisma.candidatoCaptacao.updateMany({ where: { id: cand.id, status: "sugerido" }, data: { status: "convidado", conviteToken } });
    // Envia o convite SEMPRE pelo número de recrutamento (nunca o oficial). Uma única tentativa.
    const servico = nomeServico(cand.servico);
    const cidadeUf = `${cand.cidade}/${cand.uf}`;
    const envio = await enviarConviteRecrutamento(cand.telefone, servico, cidadeUf);
    if (envio.ok && envio.messageId) {
      // Fase 22: auditoria durável do convite (id da Meta + enviado em). Base do aviso ao operador e do rastreio.
      await prisma.candidatoCaptacao.updateMany({ where: { id: cand.id }, data: { conviteMessageId: envio.messageId, conviteStatus: "SENT", conviteEnviadoEm: agora } }).catch(() => {});
      await ev("recrutamento_enviado", undefined, cand);
      return { tipo: "enviado", messageId: envio.messageId };
    }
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
  if (!recrutamentoHabilitado()) return { enfileirados: 0 };
  if (!numeroRecrutamento()) {
    // Flag ligada mas sem número: registra o motivo (sem PII) e não envia nada.
    await registrarEventoNegocio({ tipo: "recrutamento_pulado", dados: { motivo: "recrutamento_sem_numero" } }).catch(() => {});
    return { enfileirados: 0 };
  }
  // Pagina por id para o lote NÃO ficar preso nos mesmos 200 sugeridos (candidatos já examinados que não
  // dão convite — pedido resolvido, dedup, profissional — não bloqueiam os elegíveis mais novos). B6.
  const operador = normalizarWhatsApp(process.env.OWNER_ALERT_WHATSAPP);
  let enfileirados = 0;
  let cursor: string | undefined;
  let varridos = 0;
  const TETO_VARREDURA = 5000; // limite de segurança por execução
  while (enfileirados < limite && varridos < TETO_VARREDURA) {
    const cands = await prisma.candidatoCaptacao.findMany({
      where: { status: "sugerido", telefone: { not: "" } }, orderBy: { id: "asc" }, take: 200,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    }).catch(() => []);
    if (!cands.length) break;
    for (const c of cands) {
      varridos++;
      try {
        if (!c.leadId || !(await pedidoAbertoParaRecrutamento(c.leadId))) continue;
        if (operador && c.telefone === operador) continue;
        const telefoneHash = await hashTelefone(c.telefone);
        if (await jaRegistrado(c.placeId, telefoneHash)) continue;
        if (await candidatoTerminalExiste(c.placeId, c.telefone)) continue;
        if (await prisma.professional.findUnique({ where: { whatsapp: c.telefone }, select: { id: true } })) continue;
        // recipient = id do candidato (NUNCA o telefone): o job não carrega conteúdo do Google. O envio lê
        // o telefone na linha do candidato. createdAt = data de obtenção do conteúdo (base dos 30 dias). B5.
        const obtido = c.conteudoObtidoEm ?? c.createdAt;
        const r = await prisma.outboundMessage.createMany({
          skipDuplicates: true,
          data: [{ key: `recrut:cand:${c.id}`, recipient: c.id, kind: "RECRUTAMENTO", payload: { candidatoId: c.id, leadId: c.leadId }, createdAt: obtido }],
        });
        if (r.count) { enfileirados++; await ev("recrutamento_enfileirado", undefined, c); }
      } catch { console.error("[recrutamento] não foi possível enfileirar um candidato"); }
      if (enfileirados >= limite) break;
    }
    if (cands.length < 200) break;
    cursor = cands[cands.length - 1].id;
  }
  return { enfileirados };
}

// --------------------------------------------------------------------------
// Entrada pelo número de recrutamento (onboarding) — ISOLADA do número oficial.
// --------------------------------------------------------------------------
// Opt-out: só os termos claros de saída (SAIR/PARAR/NÃO QUERO/PARAR PEDIDOS/botão SAIR). Deliberadamente
// SEM o "não" solto: responder "não atendo esse serviço" não deve virar opt-out permanente (MENOR).
const SAIDA_RE = /^(sair|parar|nao quero|parar pedidos)[\s!.]*$/;

/** Link de cadastro com pré-preenchimento. `ref` é o conviteToken (alta entropia, uso único; sem PII). */
export function linkCadastro(p: { ref?: string; cidade?: string }): string {
  const qs = new URLSearchParams();
  if (p.ref) qs.set("ref", p.ref);
  if (p.cidade) qs.set("cidade", p.cidade);
  const q = qs.toString();
  return `${SITE_URL}/para-pedreiros${q ? `?${q}` : ""}`;
}

function textoConviteLink(link: string): string {
  // Honesto: NÃO promete pedido nem quantidade — o profissional PODE receber pedidos compatíveis quando
  // houver, se ativar o recebimento e verificar o número (o roteamento oferta quando há pedido ≤ 40 km).
  return `Que bom! Faça seu cadastro grátis aqui: ${link} — leva poucos minutos. ` +
    `Depois de cadastrado, com o recebimento ativado e o WhatsApp verificado, você pode receber pedidos de clientes da sua região quando houver, pelo WhatsApp do PedreirosBR. ` +
    `Para não receber mais mensagens daqui, responda SAIR.`;
}

/**
 * Processa uma mensagem recebida NO NÚMERO DE RECRUTAMENTO. Fluxo ISOLADO: nunca executa comandos do
 * número oficial (QUERO, CONTATADO, painel, cobrança…). `texto` já vem resolvido (texto livre, botão ou
 * interactive). SAIR é PERSISTIDO antes de confirmar (uma falha propaga para o webhook retentar); quem já
 * fez opt-out NÃO recebe mais nenhuma resposta automática. Anti-laço: no máximo 3 respostas por telefone a
 * cada 24 h (desconhecido no máx. 1), por UMA única chave por telefone (não dá para furar com chaves
 * separadas). Lança só em falha recuperável de persistência (o webhook devolve 503 e a Meta retenta).
 */
export async function processarRespostaRecrutamento(de: string, texto: string, agora: Date = new Date(), msgId?: string): Promise<void> {
  const nacional = canonicoWhatsApp(de.slice(2));
  const norm = (texto || "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  const telefoneHash = await hashTelefone(nacional);
  const cand = await prisma.candidatoCaptacao.findFirst({ where: { telefone: nacional }, orderBy: { updatedAt: "desc" } });

  if (SAIDA_RE.test(norm)) {
    // Persiste o opt-out ANTES de confirmar: se falhar, propaga (webhook 503 → Meta retenta), sem confirmar.
    await registrarOptOut(nacional, cand?.placeId ?? null, telefoneHash);
    if (cand) await prisma.candidatoCaptacao.updateMany({ where: { telefone: nacional, status: { in: ["sugerido", "contatado", "convidado", "interessado"] } }, data: { status: "saiu" } }).catch(() => {});
    await registrarEventoNegocio({ tipo: "recrutamento_optout", territorySlug: cand?.territorySlug ?? null }).catch(() => {});
    if (numeroRecrutamento() && await limitar(`recrut-reply:${telefoneHash}`, 3, 1440)) {
      await enviarMensagemTextoRecrutamento(de, "Pronto, você não vai mais receber mensagens do PedreirosBR por este número.").catch(() => {});
    }
    return;
  }

  // SIM ou qualquer outra mensagem → responde com o link (a janela está aberta pela entrada).
  if (!numeroRecrutamento()) return; // sem número, não responde (SAIR já foi tratado acima)
  // Opt-out é respeitado TAMBÉM na resposta reativa: quem já saiu nunca mais recebe nada (B2 / MÉDIO).
  const reg = await prisma.recrutamentoContato.findUnique({ where: { telefoneHash } }).catch(() => null);
  const optOutPorPlace = !reg && cand?.placeId
    ? await prisma.recrutamentoContato.findFirst({ where: { placeId: cand.placeId, optOut: true } }).catch(() => null)
    : null;
  if (reg?.optOut || optOutPorPlace) return; // suprime qualquer resposta automática

  // Fase 22: filtra respostas AUTOMÁTICAS de WhatsApp Business (saudação/ausência/menu, rajada ou saudação
  // longa logo após o convite) para NÃO marcar interessado nem disparar o link indevidamente. O opt-out já
  // teve prioridade acima; o interesse genuíno (sim/quero/como funciona…) é preservado dentro do classificador.
  const segundosDesdeConvite = reg?.contatadoEm
    ? (agora.getTime() - reg.contatadoEm.getTime()) / 1000
    : (cand?.conviteEnviadoEm ? (agora.getTime() - cand.conviteEnviadoEm.getTime()) / 1000 : null);
  const rajada = !!reg?.ultimaRespostaEm && (agora.getTime() - reg.ultimaRespostaEm.getTime()) <= RAJADA_MS;
  // Marca a chegada desta mensagem para detectar rajada na PRÓXIMA (best-effort; só com registro durável).
  if (reg) await prisma.recrutamentoContato.update({ where: { telefoneHash }, data: { ultimaRespostaEm: agora } }).catch(() => {});

  if (ehRespostaAutomaticaWhatsapp(texto, { segundosDesdeConvite, rajada })) {
    // Não marca interessado, não envia link, NÃO consome a cota de resposta. Só registra o evento (sem PII).
    await registrarEventoNegocio({ tipo: "recrutamento_resposta_automatica", territorySlug: cand?.territorySlug ?? null }).catch(() => {});
    return;
  }

  // Idempotência do envio do link (fase 22): chave determinística a partir da mensagem recebida (hash, sem
  // PII). Reprocessar o MESMO webhook não reenvia o link. Sem msgId (chamadas diretas), cai em aleatório.
  const idemToken = msgId ? createHash("sha256").update(msgId).digest("hex").slice(0, 24) : randomBytes(12).toString("hex");

  if (cand && cand.telefone) {
    // Garante um conviteToken (uso único) para o link, mesmo se o candidato respondeu antes do convite sair.
    let token = cand.conviteToken;
    if (!token) {
      token = novoConviteToken();
      await prisma.candidatoCaptacao.updateMany({ where: { id: cand.id, conviteToken: null }, data: { conviteToken: token } }).catch(() => {});
      const rec = await prisma.candidatoCaptacao.findUnique({ where: { id: cand.id }, select: { conviteToken: true } }).catch(() => null);
      token = rec?.conviteToken ?? token;
    }
    await prisma.candidatoCaptacao.updateMany({ where: { telefone: nacional, status: { in: ["sugerido", "contatado", "convidado"] } }, data: { status: "interessado" } }).catch(() => {});
    if (!(await limitar(`recrut-reply:${telefoneHash}`, 3, 1440))) return;
    await enviarLinkRecrutamento(de, textoConviteLink(linkCadastro({ ref: token ?? undefined, cidade: cand.territorySlug })), telefoneHash,
      { id: cand.id, territorySlug: cand.territorySlug, leadId: cand.leadId }, agora, idemToken);
  } else {
    // Remetente desconhecido (não é candidato): link sem pré-preenchimento. Mesma chave do anti-laço, mas
    // no máximo 1/24 h (teto menor na mesma janela, para não furar o teto geral com chave separada).
    if (!(await limitar(`recrut-reply:${telefoneHash}`, 1, 1440))) return;
    await enviarLinkRecrutamento(de, textoConviteLink(linkCadastro({})), telefoneHash, null, agora, idemToken);
  }
}

/**
 * Envia o link de cadastro pelo número de recrutamento e PERSISTE o resultado de forma DURÁVEL (fase 22).
 *
 * A tentativa é RESERVADA no banco ANTES de chamar a Meta: OutboundMessage kind RECRUTAMENTO_LINK, chave
 * DETERMINÍSTICA por mensagem recebida (`recrut:link:<telefoneHash>:<idemToken>`, sem PII do cliente; recipient
 * = id do candidato, nunca o telefone). Se a chave já existe (reprocessamento), NÃO reenvia (idempotente).
 * Depois do envio: sucesso → `SENT`+messageId (reconciliando callback precoce) + `recrutamento_link_enviado`;
 * recusa definitiva, resultado ambíguo (timeout/5xx) OU exceção → `REVIEW` (nunca reenvia sozinho) + log SEM
 * PII + `recrutamento_link_falhou`. O erro NUNCA é engolido e SEMPRE há um registro durável (SENDING→SENT/REVIEW).
 */
async function enviarLinkRecrutamento(
  de: string, texto: string, telefoneHash: string,
  cand: { id: string; territorySlug: string; leadId: string | null } | null, agora: Date, idemToken: string,
): Promise<void> {
  const key = `recrut:link:${telefoneHash}:${idemToken}`;
  const recipient = cand?.id ?? telefoneHash;
  const payload = cand ? { candidatoId: cand.id, leadId: cand.leadId } : {};
  const slug = cand?.territorySlug ?? null;
  const leadId = cand?.leadId ?? null;
  // Reserva ANTES de enviar: garante registro durável e idempotência (reprocessar o mesmo webhook não reenvia).
  const reservado = await prisma.outboundMessage.createMany({ skipDuplicates: true, data: [{ key, recipient, kind: "RECRUTAMENTO_LINK", payload, state: "SENDING" }] }).catch(() => ({ count: 0 }));
  if (!reservado.count) return; // já havia tentativa para esta mensagem
  const revisar = async (motivo?: string) => {
    await prisma.outboundMessage.update({ where: { key }, data: { state: "REVIEW" } }).catch(() => {});
    if (cand) await prisma.candidatoCaptacao.updateMany({ where: { id: cand.id }, data: { linkStatus: "FAILED" } }).catch(() => {});
    console.error(`[recrutamento] envio do link de cadastro não confirmado (motivo=${motivo ?? "desconhecido"}); registrado para revisão`);
    await registrarEventoNegocio({ tipo: "recrutamento_link_falhou", territorySlug: slug, leadId, ...(motivo ? { dados: { motivo } } : {}) }).catch(() => {});
  };
  try {
    const envio = await enviarMensagemTextoRecrutamento(de, texto);
    if (envio.ok && envio.messageId) {
      await prisma.outboundMessage.update({ where: { key }, data: { state: "SENT", messageId: envio.messageId } }).catch(() => {});
      if (cand) await prisma.candidatoCaptacao.updateMany({ where: { id: cand.id }, data: { linkMessageId: envio.messageId, linkStatus: "SENT", linkEnviadoEm: agora } }).catch(() => {});
      await reconciliarRecrutamentoEntrega(envio.messageId).catch(() => {});
      await registrarEventoNegocio({ tipo: "recrutamento_link_enviado", territorySlug: slug, leadId }).catch(() => {});
      return;
    }
    // Recusa definitiva OU resultado ambíguo (timeout/5xx): vai a REVIEW, nunca reenvia automaticamente.
    await revisar(envio.motivo);
  } catch {
    await revisar("excecao");
  }
}

/**
 * Callbacks de status (statuses) do NÚMERO DE RECRUTAMENTO (fase 22): trata `delivered`, `read` e `failed`,
 * SEMPRE isolado do número oficial (registrarEntregas cuida do oficial). Persiste em MessageDelivery para
 * suportar callback que chega ANTES de o messageId ser gravado no OutboundMessage, e reconcilia o job
 * correspondente (RECRUTAMENTO ou RECRUTAMENTO_LINK): delivered/read → DELIVERED, failed → REVIEW. Preserva a
 * distinção entregue × lido nos campos de auditoria do candidato. Nunca lança.
 */
export async function registrarStatusRecrutamento(payload: unknown): Promise<void> {
  const recrutamento = numerosRecrutamento();
  if (!recrutamento.length) return;
  const body = payload as { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; statuses?: { id?: string; status?: string }[] } }[] }[] };
  for (const e of body.entry ?? []) for (const c of e.changes ?? []) {
    if (!recrutamento.includes(c.value?.metadata?.phone_number_id ?? "")) continue;
    for (const s of c.value?.statuses ?? []) {
      if (typeof s.id !== "string" || !s.id || s.id.length > 512) continue;
      if (!EH_STATUS.has(s.status ?? "")) continue;
      const status = s.status as EntregaStatus;
      // MessageDelivery guarda delivered/read/failed (preserva leitura mesmo no callback precoce), sem rebaixar.
      await registrarMessageDeliveryRecrut(s.id, status);
      await aplicarEntregaRecrutamento(s.id, status);
    }
  }
}

type EntregaStatus = "delivered" | "read" | "failed";
const EH_STATUS = new Set(["delivered", "read", "failed"]);
/** Posto de cada estado: READ > DELIVERED > FAILED. Um callback nunca rebaixa um estado melhor já registrado. */
const ESTADO_RANK: Record<string, number> = { FAILED: 1, DELIVERED: 2, READ: 3 };
function estadoDeStatus(status: EntregaStatus): "DELIVERED" | "READ" | "FAILED" {
  return status === "failed" ? "FAILED" : status === "read" ? "READ" : "DELIVERED";
}

/** Persiste o recibo em MessageDelivery preservando a leitura e sem rebaixar um estado melhor (fase 22). */
async function registrarMessageDeliveryRecrut(messageId: string, status: EntregaStatus): Promise<void> {
  const novo = estadoDeStatus(status);
  try {
    const existente = await prisma.messageDelivery.findUnique({ where: { messageId } });
    if (!existente) { await prisma.messageDelivery.create({ data: { messageId, state: novo } }).catch(() => {}); return; }
    if ((ESTADO_RANK[novo] ?? 0) > (ESTADO_RANK[existente.state] ?? 0)) {
      await prisma.messageDelivery.update({ where: { messageId }, data: { state: novo } }).catch(() => {});
    }
  } catch { /* fail-safe: callback nunca derruba o fluxo */ }
}

/**
 * Reconcilia um envio de recrutamento recém-gravado (SENT + messageId) com um callback que já tenha chegado
 * (MessageDelivery). Chamado pelo outbox após gravar o convite e pelo envio do link. Preserva entregue × lido
 * (MessageDelivery guarda READ). Sem MessageDelivery, no-op.
 */
export async function reconciliarRecrutamentoEntrega(messageId: string): Promise<void> {
  const receipt = await prisma.messageDelivery.findUnique({ where: { messageId } }).catch(() => null);
  if (!receipt) return;
  const status: EntregaStatus = receipt.state === "FAILED" ? "failed" : receipt.state === "READ" ? "read" : "delivered";
  await aplicarEntregaRecrutamento(messageId, status);
}

/**
 * Aplica a entrega/leitura/falha de uma mensagem de recrutamento ao OutboundMessage (RECRUTAMENTO ou
 * RECRUTAMENTO_LINK) e à auditoria do candidato. Não lança; no-op se o job ainda não existe (o callback já
 * ficou em MessageDelivery e será reconciliado quando o messageId for gravado). Não rebaixa um estado entregue.
 */
async function aplicarEntregaRecrutamento(messageId: string, status: EntregaStatus): Promise<void> {
  const job = await prisma.outboundMessage.findUnique({ where: { messageId } }).catch(() => null);
  if (!job || (job.kind !== "RECRUTAMENTO" && job.kind !== "RECRUTAMENTO_LINK")) return;
  const destino = status === "failed" ? "REVIEW" : "DELIVERED";
  // Nunca rebaixa um já entregue (failed tardio não derruba DELIVERED) nem um REVIEW já posto.
  await prisma.outboundMessage.updateMany({ where: { key: job.key, state: { notIn: ["DELIVERED", "REVIEW"] } }, data: { state: destino } }).catch(() => {});
  const payload = job.payload as { candidatoId?: string };
  const candId = typeof payload.candidatoId === "string" ? payload.candidatoId : null;
  if (candId) await aplicarAuditoriaCandidato(candId, job.kind === "RECRUTAMENTO", messageId, status);
}

/**
 * Atualiza a auditoria do convite (isConvite) ou do link no candidato, SEM rebaixar READ e SÓ quando o
 * messageId corresponde ao gravado no candidato (`conviteMessageId`/`linkMessageId`). Isso evita que um
 * callback de link ANTIGO toque o link atual e que um callback tardio repovoe a auditoria de um candidato já
 * limpo pela retenção (cujo messageId foi zerado).
 */
async function aplicarAuditoriaCandidato(candId: string, isConvite: boolean, messageId: string, status: EntregaStatus): Promise<void> {
  const now = new Date();
  const base = isConvite ? { id: candId, conviteMessageId: messageId } : { id: candId, linkMessageId: messageId };
  if (status === "failed") {
    await prisma.candidatoCaptacao.updateMany({
      where: isConvite ? { ...base, conviteStatus: { notIn: ["DELIVERED", "READ"] } } : { ...base, linkStatus: { notIn: ["DELIVERED", "READ"] } },
      data: isConvite ? { conviteStatus: "FAILED" } : { linkStatus: "FAILED" },
    }).catch(() => {});
    return;
  }
  if (status === "read") {
    await prisma.candidatoCaptacao.updateMany({ where: base, data: isConvite
      ? { conviteStatus: "READ", conviteLidoEm: now, conviteEntregueEm: now }
      : { linkStatus: "READ", linkLidoEm: now, linkEntregueEm: now } }).catch(() => {});
    return;
  }
  // delivered: não rebaixa um READ já registrado.
  await prisma.candidatoCaptacao.updateMany({
    where: isConvite ? { ...base, NOT: { conviteStatus: "READ" } } : { ...base, NOT: { linkStatus: "READ" } },
    data: isConvite ? { conviteStatus: "DELIVERED", conviteEntregueEm: now } : { linkStatus: "DELIVERED", linkEntregueEm: now },
  }).catch(() => {});
}
