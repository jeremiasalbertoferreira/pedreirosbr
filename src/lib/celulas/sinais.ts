/**
 * Coleta dos sinais da célula a partir de Evento/dados reais (fase 13), para a máquina de estados do
 * worker. Sem PII: só contagens e datas. Uma leitura em lote (eventos da janela máxima + estado atual
 * dos profissionais), agregada em memória — volume de um operador pequeno; o teto evita varrer tudo.
 */
import type { PrismaClient } from "@prisma/client";
import { FILTRO_PERFIL_PUBLICO } from "../perfil-publico/dados";
import type { LimiaresCelula } from "./config";
import type { SinaisCelula } from "./estados";

const TETO_EVENTOS = 200000;

/** Tipos de Evento que contam como "atividade" e alimentam as contagens da célula. */
const TIPOS_ATIVIDADE = ["calculo_concluido", "pedido_consentido", "contato_entregue", "oferta_enviada", "cta_pedido_clique"];

type EvRow = { tipo: string; territorySlug: string | null; leadId: string | null; createdAt: Date };

/**
 * Sinais de todas as cidades com atividade (ou com profissionais) para um ofício. Devolve um Map
 * territorySlug → SinaisCelula. Cidades sem nenhum sinal simplesmente não aparecem (o worker as trata
 * como FECHADA sem precisar de linha).
 */
export async function coletarSinaisCelulas(
  db: PrismaClient,
  oficio: string,
  cfg: LimiaresCelula,
  agora: Date = new Date(),
): Promise<Map<string, SinaisCelula>> {
  const dia = 86400000;
  const maxDias = Math.max(cfg.demandaConsentidosDias, cfg.demandaCalculosDias, cfg.liquidaDias, cfg.dormenteSemPedidoDias, cfg.dormenteSemNadaDias);
  const desdeMax = new Date(agora.getTime() - maxDias * dia);
  const desde = (dias: number) => agora.getTime() - dias * dia;

  const [eventos, aptos, acoes30, publicadosRows] = await Promise.all([
    db.evento.findMany({
      where: { oficio, createdAt: { gte: desdeMax }, tipo: { in: TIPOS_ATIVIDADE } },
      select: { tipo: true, territorySlug: true, leadId: true, createdAt: true },
      take: TETO_EVENTOS, orderBy: { createdAt: "asc" },
    }) as Promise<EvRow[]>,
    db.professional.findMany({ where: { verifiedAt: { not: null }, recebePedidos: true, oficio }, select: { id: true, territorySlug: true } }),
    db.evento.findMany({ where: { oficio, createdAt: { gte: new Date(desde(30)) }, professionalId: { not: null } }, select: { professionalId: true }, take: TETO_EVENTOS }),
    db.professional.groupBy({ by: ["territorySlug"], where: { ...FILTRO_PERFIL_PUBLICO, oficio }, _count: { _all: true } }),
  ]);

  // Profissionais ativos por cidade: apto (verificado + recebePedidos) com ≥1 ação em 30 dias.
  const comAcao = new Set(acoes30.map((a) => a.professionalId!));
  const ativosPorCidade = new Map<string, number>();
  for (const p of aptos) {
    if (!comAcao.has(p.id)) continue;
    ativosPorCidade.set(p.territorySlug, (ativosPorCidade.get(p.territorySlug) ?? 0) + 1);
  }
  const publicadosPorCidade = new Map(publicadosRows.map((r) => [r.territorySlug, r._count._all]));

  // Agrupa eventos por cidade.
  const porCidade = new Map<string, EvRow[]>();
  for (const e of eventos) {
    if (!e.territorySlug) continue;
    (porCidade.get(e.territorySlug) ?? porCidade.set(e.territorySlug, []).get(e.territorySlug)!).push(e);
  }

  const todas = new Set<string>([...porCidade.keys(), ...ativosPorCidade.keys(), ...publicadosPorCidade.keys()]);
  const resultado = new Map<string, SinaisCelula>();
  for (const slug of todas) {
    const evs = porCidade.get(slug) ?? [];
    let consentidosDemanda = 0, calculosDemanda = 0, consentidosLiquida = 0, consentidosSemPedido = 0;
    let temAtividade = false;
    const consentidosLeadsLiquida = new Set<string>();
    const entreguesLeadsLiquida = new Set<string>();
    for (const e of evs) {
      const t = e.createdAt.getTime();
      if (t >= desde(cfg.dormenteSemNadaDias)) temAtividade = true;
      switch (e.tipo) {
        case "calculo_concluido":
          if (t >= desde(cfg.demandaCalculosDias)) calculosDemanda++;
          break;
        case "pedido_consentido":
          if (t >= desde(cfg.demandaConsentidosDias)) consentidosDemanda++;
          if (t >= desde(cfg.dormenteSemPedidoDias)) consentidosSemPedido++;
          if (t >= desde(cfg.liquidaDias)) { consentidosLiquida++; if (e.leadId) consentidosLeadsLiquida.add(e.leadId); }
          break;
        case "contato_entregue":
          if (t >= desde(cfg.liquidaDias) && e.leadId) entreguesLeadsLiquida.add(e.leadId);
          break;
      }
    }
    let atendimento: number | null = null;
    if (consentidosLeadsLiquida.size) {
      let atendidos = 0;
      for (const lead of consentidosLeadsLiquida) if (entreguesLeadsLiquida.has(lead)) atendidos++;
      atendimento = atendidos / consentidosLeadsLiquida.size;
    }
    resultado.set(slug, {
      consentidosDemanda, calculosDemanda,
      perfisPublicados: (publicadosPorCidade.get(slug) as number) ?? 0,
      ativos: ativosPorCidade.get(slug) ?? 0,
      atendimento, consentidosLiquida, consentidosSemPedido, temAtividade,
    });
  }
  return resultado;
}
