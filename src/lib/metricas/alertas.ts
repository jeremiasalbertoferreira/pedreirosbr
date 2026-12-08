/**
 * Alertas automáticos do painel — os "kills" (fase 7). Calculados pelo worker 1x/dia e enviados ao
 * operador pelo canal de aviso existente (outbox TEXT) SÓ quando mudam de estado (sem repetir). Todos os
 * limiares vêm do arquivo único src/lib/metricas/limiares.ts, respeitando os mínimos de amostra.
 *
 * O estado atual dos alertas fica em SystemState (`alertas:estado`), para o painel mostrar e para não
 * repetir o mesmo aviso. Fora da janela de 24 h o texto livre ao operador pode não ser entregue pela Meta
 * (vai a REVIEW), mas o painel é o registro durável do alerta.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { normalizarWhatsApp } from "../public-request";
import { paraFormatoInternacional } from "../whatsapp";
import { janelaAberta } from "../contato-whatsapp";
import { getCidade } from "../data/cidades";
import { FILTRO_PERFIL_PUBLICO } from "../perfil-publico/dados";
import { lerLimiares, type Limiares } from "./limiares";
import { resumoPainel } from "./consultas";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

export const ALERTAS_KEY = "alertas:estado";
export const ALERTAS_RUN_KEY = "alertas:lastRunAt";
const SENTINELA = "1970-01-01T00:00:00.000Z";

export interface Alerta { chave: string; ativo: boolean; texto: string }

function labelCidade(slug: string): string {
  const c = getCidade(slug);
  return c ? `${c.nome}/${c.uf}` : slug;
}

/** Avalia todos os kills. Devolve a lista completa (ativos e inativos), para o painel e a comparação. */
export async function avaliarAlertas(db: PrismaClient, env: Env = process.env, agora: Date = new Date()): Promise<Alerta[]> {
  const L: Limiares = lerLimiares(env);
  const alertas: Alerta[] = [];

  // --- Métricas acumuladas (toda a tabela Evento) para os kills de amostra cumulativa.
  const [calc, pedidos, consentidosTotal] = await Promise.all([
    db.evento.count({ where: { tipo: "calculo_concluido" } }),
    db.evento.count({ where: { tipo: "pedido_criado" } }),
    db.evento.count({ where: { tipo: "pedido_consentido" } }),
  ]);
  // cálculo→pedido
  {
    const taxa = calc > 0 ? pedidos / calc : 0;
    const ativo = calc >= L.calcPedidoMinAmostra && taxa < L.calcPedidoMin;
    alertas.push({ chave: "calc_pedido", ativo, texto:
      `Conversão cálculo→pedido baixa: ${(taxa * 100).toFixed(1)}% em ${calc} cálculos (mínimo ${(L.calcPedidoMin * 100).toFixed(1)}%).` });
  }

  // --- Profissionais (estado atual). "cadastros" = cadastros confirmados (telefone verificado).
  // Publicação e Pro usam o FILTRO público REAL (opt-in + verificado + slug + status ativo), não só o opt-in,
  // e o Pro conta assinantes QUE TÊM perfil publicado — populações comparáveis.
  const [cadastrados, publicados, assinantes] = await Promise.all([
    db.professional.count({ where: { verifiedAt: { not: null } } }),
    db.professional.count({ where: FILTRO_PERFIL_PUBLICO }),
    db.professional.count({ where: { ...FILTRO_PERFIL_PUBLICO, status: "assinante" } }),
  ]);
  // publicação
  {
    const taxa = cadastrados > 0 ? publicados / cadastrados : 0;
    const ativo = cadastrados >= L.publicacaoMinCadastros && taxa < L.publicacaoMin;
    alertas.push({ chave: "publicacao", ativo, texto:
      `Publicação de perfis baixa: ${publicados} de ${cadastrados} cadastrados (${(taxa * 100).toFixed(0)}%, mínimo ${(L.publicacaoMin * 100).toFixed(0)}%).` });
  }
  // Pro (assinantes) % dos publicados
  {
    const taxa = publicados > 0 ? assinantes / publicados : 0;
    const ativo = publicados >= L.proMinPublicados && taxa < L.proMin;
    alertas.push({ chave: "pro", ativo, texto:
      `Poucos assinantes: ${assinantes} de ${publicados} publicados (${(taxa * 100).toFixed(0)}%, mínimo ${(L.proMin * 100).toFixed(0)}%).` });
  }

  // --- Atendimento (últimos 30 dias).
  {
    const r30 = await resumoPainel(db, 30, agora);
    const consentidos30 = r30.total.consentidos;
    const atendimento = r30.total.atendimento ?? 0;
    const ativo = consentidos30 >= L.atendimentoMinConsentidos && atendimento < L.atendimentoMin;
    alertas.push({ chave: "atendimento", ativo, texto:
      `Atendimento baixo: ${(atendimento * 100).toFixed(0)}% dos ${consentidos30} consentidos (30 dias) receberam contato entregue (mínimo ${(L.atendimentoMin * 100).toFixed(0)}%).` });
  }

  // --- RPP_lead = receita de contato / pedidos consentidos (acumulado).
  {
    const pagos = await db.evento.findMany({ where: { tipo: "pagamento_confirmado" }, select: { valorCentavos: true, dados: true }, take: 100000 });
    const receitaContato = pagos.reduce((s, p) => s + ((p.dados as { oferta?: string } | null)?.oferta === "paga" && typeof p.valorCentavos === "number" ? p.valorCentavos : 0), 0);
    const rpp = consentidosTotal > 0 ? receitaContato / consentidosTotal : 0;
    const ativo = consentidosTotal >= L.rppLeadMinConsentidos && rpp < L.rppLeadMinCentavos;
    alertas.push({ chave: "rpp_lead", ativo, texto:
      `RPP_lead baixo: R$ ${(rpp / 100).toFixed(2)} por consentido em ${consentidosTotal} consentidos (mínimo R$ ${(L.rppLeadMinCentavos / 100).toFixed(2)}).` });
  }

  // --- Cidade com >= N ativos e 0 pedido em M dias (um alerta por cidade).
  {
    const desde30 = new Date(agora.getTime() - 30 * 86400000);
    const [aptos, acoes, pedidosRecentes] = await Promise.all([
      db.professional.findMany({ where: { verifiedAt: { not: null }, recebePedidos: true }, select: { id: true, territorySlug: true } }),
      db.evento.findMany({ where: { createdAt: { gte: desde30 }, professionalId: { not: null } }, select: { professionalId: true }, take: 100000 }),
      db.evento.groupBy({ by: ["territorySlug"], where: { tipo: "pedido_criado", createdAt: { gte: new Date(agora.getTime() - L.cidadeAtivosSemPedidoDias * 86400000) } }, _count: { _all: true } }),
    ]);
    const comAcao = new Set(acoes.map(a => a.professionalId!));
    const ativosPorCidade = new Map<string, number>();
    for (const p of aptos) if (comAcao.has(p.id)) ativosPorCidade.set(p.territorySlug, (ativosPorCidade.get(p.territorySlug) ?? 0) + 1);
    const pedidosPorCidade = new Map(pedidosRecentes.filter(r => r.territorySlug).map(r => [r.territorySlug as string, r._count._all]));
    for (const [slug, ativos] of ativosPorCidade) {
      const ativo = ativos >= L.cidadeAtivosSemPedidoMin && (pedidosPorCidade.get(slug) ?? 0) === 0;
      alertas.push({ chave: `cidade_sem_pedido:${slug}`, ativo, texto:
        `${labelCidade(slug)} tem ${ativos} profissional(is) ativo(s) e 0 pedido em ${L.cidadeAtivosSemPedidoDias} dias.` });
    }
  }

  return alertas;
}

function lerEstado(value: string | null | undefined): Record<string, boolean> {
  if (!value) return {};
  try { const o = JSON.parse(value); return o && typeof o === "object" ? o : {}; } catch { return {}; }
}

/** Alertas ativos agora (para o painel). */
export async function alertasAtivos(db: Db): Promise<string[]> {
  const row = await db.systemState.findUnique({ where: { key: ALERTAS_KEY } });
  const estado = lerEstado(row?.value);
  return Object.entries(estado).filter(([, v]) => v).map(([k]) => k);
}

/**
 * Avalia e, para cada alerta recém-ATIVADO (mudou de inativo para ativo desde a última execução), envia
 * UM aviso ao operador. Grava o novo estado. Idempotente: alerta que já estava ativo não repete.
 */
export async function processarAlertas(db: PrismaClient, env: Env = process.env, agora: Date = new Date()): Promise<{ ativados: string[] }> {
  const alertas = await avaliarAlertas(db, env, agora);
  const row = await db.systemState.findUnique({ where: { key: ALERTAS_KEY } });
  const anterior = lerEstado(row?.value);
  const novo: Record<string, boolean> = {};
  const ativados: string[] = [];
  for (const a of alertas) {
    novo[a.chave] = a.ativo;
    if (a.ativo && !anterior[a.chave]) ativados.push(a.chave);
  }
  // Preserva no estado as chaves que sumiram da avaliação atual como inativas (ex.: cidade que saiu da lista).
  for (const k of Object.keys(anterior)) if (!(k in novo)) novo[k] = false;

  const value = JSON.stringify(novo);
  await db.systemState.upsert({ where: { key: ALERTAS_KEY }, create: { key: ALERTAS_KEY, value }, update: { value } });

  if (ativados.length) {
    const operador = normalizarWhatsApp(env.OWNER_ALERT_WHATSAPP);
    // Alerta é mensagem iniciada pela empresa e NÃO transacional: o painel SEMPRE guarda o estado (acima);
    // o texto livre ao operador só é enfileirado se a janela de 24 h dele estiver aberta.
    if (operador && await janelaAberta(db, paraFormatoInternacional(operador), agora)) {
      const textos = alertas.filter(a => ativados.includes(a.chave)).map(a => `• ${a.texto}`);
      const dia = agora.toISOString().slice(0, 10);
      await db.outboundMessage.createMany({ skipDuplicates: true, data: [{
        key: `alert:kill:${dia}:${ativados.join(",").slice(0, 100)}`, recipient: operador, kind: "TEXT",
        payload: { text: `PedreirosBR — operador: alertas do painel mudaram de estado:\n${textos.join("\n")}\n\nVeja o painel para detalhes.` },
      }] }).catch(() => {});
    }
  }
  return { ativados };
}

/** Roda os alertas no máximo 1x/dia (reserva atômica). Nunca lança para o worker. */
export async function processarAlertasSeDevido(db: PrismaClient, agora: Date = new Date()): Promise<{ rodou: boolean; ativados: string[] }> {
  const corte = new Date(agora.getTime() - 86400000).toISOString();
  const agoraIso = agora.toISOString();
  await db.systemState.createMany({ data: [{ key: ALERTAS_RUN_KEY, value: SENTINELA }], skipDuplicates: true });
  const reserva = await db.systemState.updateMany({ where: { key: ALERTAS_RUN_KEY, value: { lt: corte } }, data: { value: agoraIso } });
  if (!reserva.count) return { rodou: false, ativados: [] };
  try {
    const r = await processarAlertas(db, process.env, agora);
    return { rodou: true, ativados: r.ativados };
  } catch {
    await db.systemState.updateMany({ where: { key: ALERTAS_RUN_KEY, value: agoraIso }, data: { value: SENTINELA } }).catch(() => {});
    return { rodou: false, ativados: [] };
  }
}
