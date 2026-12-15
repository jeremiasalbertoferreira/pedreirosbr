/**
 * Campanhas do anunciante (fase 20): CPC (leilão), patrocínio local (cidade, até N por cidade) e patrocínio
 * de categoria (1 por serviço). Criação em RASCUNHO; ativação valida e, no patrocínio, DEBITA o mês do saldo
 * (DEBITO_MENSAL idempotente por campanha+período). Pausar/retomar/encerrar. Estimativa de exibições (30 d).
 *
 * NUNCA toca roteamento/distribuição/pedidos. O limite de patrocinadores por cidade e o "1 por serviço" são
 * serializados por advisory lock (como o destaque do profissional), recontando dentro da trava.
 */
import { prisma } from "../db";
import { randomBytes } from "node:crypto";
import { servicoValido, cidadeValida } from "./catalogo";
import {
  adsCpcMinCentavos, adsOrcamentoDiarioMinCentavos, adsPatrocinioLocalMax, precoPatrocinioLocalCentavos,
  adsPrecoCategoriaCentavos, PATROCINIO_PERIODO_DIAS, POSICOES, PORTES, diaSaoPaulo, adsHabilitado,
} from "./config";
import { aplicarLancamentoTx } from "./saldo";

export type TipoCampanha = "CPC" | "PATROCINIO_LOCAL" | "PATROCINIO_CATEGORIA";

const UFS = new Set(["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO"]);

export interface EntradaCampanha {
  criativoId: string;
  nome: string;
  tipo: TipoCampanha;
  posicoes: string[];
  geoTipo?: string;
  uf?: string | null;
  cidadeSlug?: string | null;
  raioKm?: number | null;
  servicos?: string[];
  portes?: string[];
  lanceCentavos?: number | null;
  orcamentoDiarioCentavos?: number | null;
  renovacaoAutomatica?: boolean;
}

export interface ResultadoCampanha {
  ok: boolean;
  erro?: string;
  campanhaId?: string;
  status?: string;
}

function gerarCodigo(): string {
  return randomBytes(6).toString("hex");
}

function posicoesValidas(posicoes: string[]): boolean {
  return Array.isArray(posicoes) && posicoes.length > 0 && posicoes.every((p) => (POSICOES as readonly string[]).includes(p));
}

/** Cria a campanha em RASCUNHO, validando tudo. Não ativa nem debita. */
export async function criarCampanha(anuncianteId: string, e: EntradaCampanha): Promise<ResultadoCampanha> {
  const criativo = await prisma.anuncioCriativo.findFirst({ where: { id: e.criativoId, anuncianteId } });
  if (!criativo) return { ok: false, erro: "criativo_invalido" };
  if (!["CPC", "PATROCINIO_LOCAL", "PATROCINIO_CATEGORIA"].includes(e.tipo)) return { ok: false, erro: "tipo_invalido" };
  if (!posicoesValidas(e.posicoes)) return { ok: false, erro: "posicoes_invalidas" };
  const nome = (e.nome ?? "").trim();
  if (!nome || nome.length > 120) return { ok: false, erro: "nome_invalido" };
  const servicos = (e.servicos ?? []).filter((s) => servicoValido(s));
  if ((e.servicos ?? []).some((s) => !servicoValido(s))) return { ok: false, erro: "servico_invalido" };
  const portes = (e.portes ?? []).filter((p) => (PORTES as readonly string[]).includes(p));

  // Posições por tipo: categoria só entrega em "servico"; local só nas posições de contexto de cidade.
  // (Evita cobrar por uma combinação que o servidor nunca entregaria naquele produto.)
  let posicoes = e.posicoes;
  if (e.tipo === "PATROCINIO_CATEGORIA") posicoes = ["servico"];
  else if (e.tipo === "PATROCINIO_LOCAL") {
    posicoes = e.posicoes.filter((p) => p !== "servico");
    if (!posicoes.length) return { ok: false, erro: "posicoes_invalidas" };
  }

  const base = {
    codigo: gerarCodigo(), anuncianteId, criativoId: e.criativoId, nome, tipo: e.tipo,
    posicoes, servicos, portes, renovacaoAutomatica: e.renovacaoAutomatica ?? true,
    status: "RASCUNHO",
  };

  if (e.tipo === "CPC") {
    const geoTipo = e.geoTipo ?? "BRASIL";
    if (!["BRASIL", "UF", "CIDADE", "RAIO"].includes(geoTipo)) return { ok: false, erro: "geo_invalido" };
    if (geoTipo === "UF" && (!e.uf || !UFS.has(e.uf.toUpperCase()))) return { ok: false, erro: "uf_invalida" };
    if ((geoTipo === "CIDADE" || geoTipo === "RAIO") && !cidadeValida(e.cidadeSlug)) return { ok: false, erro: "cidade_invalida" };
    const raioKm = geoTipo === "RAIO" ? Number(e.raioKm) : null;
    if (geoTipo === "RAIO" && (!Number.isFinite(raioKm!) || raioKm! < 0 || raioKm! > 100)) return { ok: false, erro: "raio_invalido" };
    const lance = Number(e.lanceCentavos);
    if (!Number.isInteger(lance) || lance < adsCpcMinCentavos()) return { ok: false, erro: "lance_abaixo_minimo" };
    const orc = Number(e.orcamentoDiarioCentavos);
    if (!Number.isInteger(orc) || orc < adsOrcamentoDiarioMinCentavos()) return { ok: false, erro: "orcamento_abaixo_minimo" };
    const c = await prisma.anuncioCampanha.create({ data: {
      ...base, geoTipo, uf: geoTipo === "UF" ? e.uf!.toUpperCase() : null,
      cidadeSlug: geoTipo === "CIDADE" || geoTipo === "RAIO" ? e.cidadeSlug! : null,
      raioKm: geoTipo === "RAIO" ? raioKm : null, lanceCentavos: lance, orcamentoDiarioCentavos: orc,
    } });
    return { ok: true, campanhaId: c.id, status: c.status };
  }

  if (e.tipo === "PATROCINIO_LOCAL") {
    if (!cidadeValida(e.cidadeSlug)) return { ok: false, erro: "cidade_invalida" };
    const c = await prisma.anuncioCampanha.create({ data: {
      ...base, geoTipo: "CIDADE", cidadeSlug: e.cidadeSlug!, precoMensalCentavos: precoPatrocinioLocalCentavos(e.cidadeSlug!),
    } });
    return { ok: true, campanhaId: c.id, status: c.status };
  }

  // PATROCINIO_CATEGORIA: exatamente 1 serviço.
  if (servicos.length !== 1) return { ok: false, erro: "servico_unico_obrigatorio" };
  const c = await prisma.anuncioCampanha.create({ data: {
    ...base, geoTipo: "BRASIL", servicos, precoMensalCentavos: adsPrecoCategoriaCentavos(),
  } });
  return { ok: true, campanhaId: c.id, status: c.status };
}

/** Vagas restantes de patrocínio local numa cidade (anunciantes distintos com campanha ATIVA). */
export async function vagasPatrocinioLocal(cidadeSlug: string): Promise<{ max: number; usadas: number; restantes: number }> {
  const rows = await prisma.anuncioCampanha.findMany({ where: { tipo: "PATROCINIO_LOCAL", cidadeSlug, status: "ATIVA" }, select: { anuncianteId: true } });
  const usadas = new Set(rows.map((r) => r.anuncianteId)).size;
  const max = adsPatrocinioLocalMax();
  return { max, usadas, restantes: Math.max(0, max - usadas) };
}

/**
 * Ativa uma campanha. CPC: só valida e ATIVA. Patrocínio: confere vaga/unicidade (sob advisory lock),
 * DEBITA o mês do saldo (idempotente por período) e define o período; sem saldo → não ativa.
 */
export async function ativarCampanha(anuncianteId: string, campanhaId: string, agora: Date = new Date()): Promise<ResultadoCampanha> {
  if (!adsHabilitado()) return { ok: false, erro: "vitrine_desabilitada" };
  const c = await prisma.anuncioCampanha.findFirst({ where: { id: campanhaId, anuncianteId }, include: { criativo: true, anunciante: true } });
  if (!c) return { ok: false, erro: "campanha_invalida" };
  if (c.anunciante.status !== "ATIVO") return { ok: false, erro: "anunciante_inativo" };
  if (c.criativo.status !== "APROVADO") return { ok: false, erro: "criativo_nao_aprovado" };
  if (!["RASCUNHO", "PAUSADA", "SEM_SALDO"].includes(c.status)) return { ok: false, erro: "estado_invalido" };

  if (c.tipo === "CPC") {
    await prisma.anuncioCampanha.update({ where: { id: campanhaId }, data: { status: "ATIVA" } });
    return { ok: true, campanhaId, status: "ATIVA" };
  }

  // Patrocínio: trava por recurso (cidade ou serviço), reconta e debita o mês. Revalida criativo/anunciante
  // DENTRO da trava (um criativo que voltou a EM_ANALISE não pode gerar mensalidade).
  const lockKey = c.tipo === "PATROCINIO_LOCAL" ? `anuncio-local:${c.cidadeSlug}` : `anuncio-cat:${c.servicos[0]}`;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    const cur = await tx.anuncioCampanha.findUnique({ where: { id: campanhaId }, include: { criativo: true, anunciante: true } });
    if (!cur || cur.anunciante.status !== "ATIVO") return { ok: false, erro: "anunciante_inativo" };
    if (cur.criativo.status !== "APROVADO") return { ok: false, erro: "criativo_nao_aprovado" };
    if (c.tipo === "PATROCINIO_LOCAL") {
      // Um patrocínio local ATIVO por anunciante/cidade (o rodízio é por anunciante). E teto por cidade.
      const jaDesteAnunciante = await tx.anuncioCampanha.count({ where: { tipo: "PATROCINIO_LOCAL", cidadeSlug: c.cidadeSlug!, status: "ATIVA", anuncianteId, id: { not: campanhaId } } });
      if (jaDesteAnunciante > 0) return { ok: false, erro: "ja_tem_patrocinio_local" };
      const rows = await tx.anuncioCampanha.findMany({ where: { tipo: "PATROCINIO_LOCAL", cidadeSlug: c.cidadeSlug!, status: "ATIVA", id: { not: campanhaId } }, select: { anuncianteId: true } });
      if (new Set(rows.map((r) => r.anuncianteId)).size >= adsPatrocinioLocalMax()) return { ok: false, erro: "cidade_cheia" };
    } else {
      const outro = await tx.anuncioCampanha.count({ where: { tipo: "PATROCINIO_CATEGORIA", status: "ATIVA", id: { not: campanhaId }, servicos: { has: c.servicos[0] } } });
      if (outro > 0) return { ok: false, erro: "categoria_ocupada" };
    }
    // Retomada DENTRO de um período já pago (pausa anterior): reativa SEM cobrar de novo o mês corrente.
    if (c.periodoFim && c.periodoFim > agora) {
      await tx.anuncioCampanha.update({ where: { id: campanhaId }, data: { status: "ATIVA" } });
      return { ok: true, campanhaId, status: "ATIVA" };
    }
    const preco = c.precoMensalCentavos ?? (c.tipo === "PATROCINIO_LOCAL" ? precoPatrocinioLocalCentavos(c.cidadeSlug!) : adsPrecoCategoriaCentavos());
    const periodoInicio = agora;
    const periodoFim = new Date(agora.getTime() + PATROCINIO_PERIODO_DIAS * 86400000);
    const ref = `${campanhaId}:${diaSaoPaulo(periodoInicio)}`;
    // Débito na MESMA transação da ativação (sem transação aninhada): tudo ou nada.
    const deb = await aplicarLancamentoTx(tx, { anuncianteId, tipo: "DEBITO_MENSAL", valorCentavos: -Math.abs(preco), referencia: ref });
    if (!deb.ok) return { ok: false, erro: "sem_saldo" };
    await tx.anuncioCampanha.update({ where: { id: campanhaId }, data: {
      status: "ATIVA", precoMensalCentavos: preco, periodoInicio, periodoFim,
    } });
    return { ok: true, campanhaId, status: "ATIVA" };
  });
}

/** Edita uma campanha CPC (lance, orçamento diário e segmentação). Revalida mínimos; não mexe em patrocínio. */
export async function editarCampanhaCpc(anuncianteId: string, campanhaId: string, e: { lanceCentavos?: number | null; orcamentoDiarioCentavos?: number | null; posicoes?: string[]; servicos?: string[]; portes?: string[]; geoTipo?: string; uf?: string | null; cidadeSlug?: string | null; raioKm?: number | null }): Promise<ResultadoCampanha> {
  const c = await prisma.anuncioCampanha.findFirst({ where: { id: campanhaId, anuncianteId } });
  if (!c) return { ok: false, erro: "campanha_invalida" };
  if (c.tipo !== "CPC") return { ok: false, erro: "tipo_invalido" };
  const data: Record<string, unknown> = {};
  if (e.lanceCentavos != null) { if (!Number.isInteger(e.lanceCentavos) || e.lanceCentavos < adsCpcMinCentavos()) return { ok: false, erro: "lance_abaixo_minimo" }; data.lanceCentavos = e.lanceCentavos; }
  if (e.orcamentoDiarioCentavos != null) { if (!Number.isInteger(e.orcamentoDiarioCentavos) || e.orcamentoDiarioCentavos < adsOrcamentoDiarioMinCentavos()) return { ok: false, erro: "orcamento_abaixo_minimo" }; data.orcamentoDiarioCentavos = e.orcamentoDiarioCentavos; }
  if (e.posicoes && e.posicoes.length) { if (!posicoesValidas(e.posicoes)) return { ok: false, erro: "posicoes_invalidas" }; data.posicoes = e.posicoes; }
  if (e.servicos) { if (e.servicos.some((s) => !servicoValido(s))) return { ok: false, erro: "servico_invalido" }; data.servicos = e.servicos.filter((s) => servicoValido(s)); }
  if (e.portes) data.portes = e.portes.filter((p) => (PORTES as readonly string[]).includes(p));
  if (e.geoTipo) {
    if (!["BRASIL", "UF", "CIDADE", "RAIO"].includes(e.geoTipo)) return { ok: false, erro: "geo_invalido" };
    if (e.geoTipo === "UF" && (!e.uf || !UFS.has(e.uf.toUpperCase()))) return { ok: false, erro: "uf_invalida" };
    if ((e.geoTipo === "CIDADE" || e.geoTipo === "RAIO") && !cidadeValida(e.cidadeSlug)) return { ok: false, erro: "cidade_invalida" };
    const raioKm = e.geoTipo === "RAIO" ? Number(e.raioKm) : null;
    if (e.geoTipo === "RAIO" && (!Number.isFinite(raioKm!) || raioKm! < 0 || raioKm! > 100)) return { ok: false, erro: "raio_invalido" };
    data.geoTipo = e.geoTipo;
    data.uf = e.geoTipo === "UF" ? e.uf!.toUpperCase() : null;
    data.cidadeSlug = e.geoTipo === "CIDADE" || e.geoTipo === "RAIO" ? e.cidadeSlug! : null;
    data.raioKm = e.geoTipo === "RAIO" ? raioKm : null;
  }
  if (!Object.keys(data).length) return { ok: false, erro: "nada_a_editar" };
  await prisma.anuncioCampanha.update({ where: { id: campanhaId }, data });
  return { ok: true, campanhaId, status: c.status };
}

export async function pausarCampanha(anuncianteId: string, campanhaId: string): Promise<ResultadoCampanha> {
  const r = await prisma.anuncioCampanha.updateMany({ where: { id: campanhaId, anuncianteId, status: { in: ["ATIVA", "SEM_SALDO"] } }, data: { status: "PAUSADA" } });
  return r.count ? { ok: true, campanhaId, status: "PAUSADA" } : { ok: false, erro: "estado_invalido" };
}

export async function encerrarCampanha(anuncianteId: string, campanhaId: string): Promise<ResultadoCampanha> {
  // Encerrar patrocínio não devolve o mês corrente (o débito já ocorreu). A campanha para de servir.
  const r = await prisma.anuncioCampanha.updateMany({ where: { id: campanhaId, anuncianteId, status: { notIn: ["ENCERRADA"] } }, data: { status: "ENCERRADA", renovacaoAutomatica: false } });
  return r.count ? { ok: true, campanhaId, status: "ENCERRADA" } : { ok: false, erro: "estado_invalido" };
}

/**
 * Estimativa de exibições do recorte nos últimos 30 dias. Usa AnuncioEvento (que tem a dimensão SERVIÇO,
 * ausente do agregado diário): conta impressões do recorte efetivo (posição/cidade/serviço). Eventos vivem
 * 90 dias — suficiente para a janela de 30. Sem 30+ impressões no recorte → "sem histórico suficiente".
 */
export async function estimativaExibicoes(recorte: { posicao?: string; cidadeSlug?: string | null; servico?: string | null }): Promise<{ impressoes: number; texto: string }> {
  const desde = new Date(Date.now() - 30 * 86400000);
  const where: Record<string, unknown> = { tipo: "impressao", createdAt: { gte: desde } };
  if (recorte.posicao) where.posicao = recorte.posicao;
  if (recorte.cidadeSlug) where.cidadeSlug = recorte.cidadeSlug;
  if (recorte.servico) where.servico = recorte.servico;
  const impressoes = await prisma.anuncioEvento.count({ where });
  if (impressoes < 30) return { impressoes, texto: "sem histórico suficiente" };
  return { impressoes, texto: `cerca de ${impressoes.toLocaleString("pt-BR")} exibições nos últimos 30 dias (estimativa, sem garantia)` };
}
