/**
 * Consultas do funil (fase 7) a partir da tabela Evento, para o painel e os alertas. Sem PII: a tabela
 * Evento não guarda telefone/nome/CPF; aqui só contamos e somamos. Definições exatas em docs/METRICAS.md.
 *
 * Janela: eventos dos últimos N dias (createdAt). A agregação lê os eventos da janela (take limitado) e
 * conta em memória — volume de um operador pequeno; o teto evita varrer a tabela inteira.
 */
import type { PrismaClient } from "@prisma/client";
import { FILTRO_PERFIL_PUBLICO } from "../perfil-publico/dados";

const TETO_EVENTOS = 100000;

export interface MetricasCidade {
  cidade: string;
  calculos: number;
  ctaCliques: number;
  pedidos: number;
  consentidos: number;
  ofertas: number;
  aceites: number;
  entregas: number;
  receitaCentavos: number;
  atendimento: number | null;     // fração 0..1 (consentidos com contato entregue / consentidos)
  medianaAceiteSeg: number | null; // mediana do tempo oferta_enviada(paga) → oferta_aceita
  ativos: number;                  // pedreiros ativos (verificado + recebePedidos + ação em 30 dias)
  publicados: number;              // perfis publicados (estado atual)
  assinantes: number;              // assinantes em dia (estado atual)
  fechamentos: number;             // respostas D+14
  fechamentosFechou: number;
  ticketMedioCentavos: number | null; // média do valor dos fechamentos FECHOU com valor
}

export interface ResumoPainel {
  dias: number;
  cidades: MetricasCidade[];
  total: MetricasCidade;
}

function vazia(cidade: string): MetricasCidade {
  return {
    cidade, calculos: 0, ctaCliques: 0, pedidos: 0, consentidos: 0, ofertas: 0, aceites: 0, entregas: 0,
    receitaCentavos: 0, atendimento: null, medianaAceiteSeg: null, ativos: 0, publicados: 0, assinantes: 0,
    fechamentos: 0, fechamentosFechou: 0, ticketMedioCentavos: null,
  };
}

function mediana(valores: number[]): number | null {
  if (!valores.length) return null;
  const s = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(s.length / 2);
  return s.length % 2 ? s[meio] : Math.round((s[meio - 1] + s[meio]) / 2);
}

type Ev = { tipo: string; territorySlug: string | null; leadId: string | null; deliveryId: string | null; professionalId: string | null; valorCentavos: number | null; dados: unknown; createdAt: Date };

/**
 * Resumo por cidade e total dos últimos N dias. `cidadesDoEstado` opcional restringe (não usado hoje).
 */
export async function resumoPainel(db: PrismaClient, dias: number, agora: Date = new Date()): Promise<ResumoPainel> {
  const desde = new Date(agora.getTime() - dias * 86400000);
  const eventos = await db.evento.findMany({
    where: { createdAt: { gte: desde } },
    select: { tipo: true, territorySlug: true, leadId: true, deliveryId: true, professionalId: true, valorCentavos: true, dados: true, createdAt: true },
    take: TETO_EVENTOS, orderBy: { createdAt: "asc" },
  }) as Ev[];

  // Agrupa por cidade. territorySlug nulo (ex.: alguns eventos de navegador) cai em "_sem_cidade".
  const porCidade = new Map<string, Ev[]>();
  for (const e of eventos) {
    const chave = e.territorySlug ?? "_sem_cidade";
    (porCidade.get(chave) ?? porCidade.set(chave, []).get(chave)!).push(e);
  }

  // Estado atual de profissionais por cidade (ativos/publicados/assinantes). Ativo = verificado +
  // recebePedidos + ao menos uma ação (evento com professionalId) nos últimos 30 dias.
  const desde30 = new Date(agora.getTime() - 30 * 86400000);
  const [aptos, publicadosRows, assinantesRows, acoes30] = await Promise.all([
    db.professional.findMany({ where: { verifiedAt: { not: null }, recebePedidos: true }, select: { id: true, territorySlug: true } }),
    db.professional.groupBy({ by: ["territorySlug"], where: FILTRO_PERFIL_PUBLICO, _count: { _all: true } }),
    db.professional.groupBy({ by: ["territorySlug"], where: { status: "assinante" }, _count: { _all: true } }),
    db.evento.findMany({ where: { createdAt: { gte: desde30 }, professionalId: { not: null } }, select: { professionalId: true }, take: TETO_EVENTOS }),
  ]);
  const profsComAcao = new Set(acoes30.map(a => a.professionalId!));
  const ativosPorCidade = new Map<string, number>();
  for (const p of aptos) {
    if (!profsComAcao.has(p.id)) continue;
    ativosPorCidade.set(p.territorySlug, (ativosPorCidade.get(p.territorySlug) ?? 0) + 1);
  }
  const publicadosPorCidade = new Map(publicadosRows.map(r => [r.territorySlug, r._count._all]));
  const assinantesPorCidade = new Map(assinantesRows.map(r => [r.territorySlug, r._count._all]));

  const cidades: MetricasCidade[] = [];
  const todas = new Set<string>([...porCidade.keys(), ...ativosPorCidade.keys(), ...publicadosPorCidade.keys(), ...assinantesPorCidade.keys()]);
  for (const slug of todas) {
    const evs = porCidade.get(slug) ?? [];
    const m = agregar(slug, evs);
    m.ativos = ativosPorCidade.get(slug) ?? 0;
    m.publicados = (publicadosPorCidade.get(slug) as number) ?? 0;
    m.assinantes = (assinantesPorCidade.get(slug) as number) ?? 0;
    cidades.push(m);
  }
  cidades.sort((a, b) => b.pedidos - a.pedidos || b.calculos - a.calculos || a.cidade.localeCompare(b.cidade));

  // Total: agrega TODOS os eventos juntos + somatórios de estado.
  const total = agregar("Total", eventos);
  total.ativos = [...ativosPorCidade.values()].reduce((s, n) => s + n, 0);
  total.publicados = publicadosRows.reduce((s, r) => s + r._count._all, 0);
  total.assinantes = assinantesRows.reduce((s, r) => s + r._count._all, 0);

  return { dias, cidades, total };
}

/** Conta/soma um conjunto de eventos de uma cidade (ou de tudo). */
function agregar(cidade: string, evs: Ev[]): MetricasCidade {
  const m = vazia(cidade);
  const consentidosLeads = new Set<string>();
  const entreguesLeads = new Set<string>();
  const ofertaPagaEnviada = new Map<string, number>(); // deliveryId → ts (oferta_enviada paga)
  const aceiteTs = new Map<string, number>();           // deliveryId → ts (oferta_aceita)
  const ticket: number[] = [];
  for (const e of evs) {
    switch (e.tipo) {
      case "calculo_concluido": m.calculos++; break;
      case "cta_pedido_clique": m.ctaCliques++; break;
      case "pedido_criado": m.pedidos++; break;
      case "pedido_consentido": m.consentidos++; if (e.leadId) consentidosLeads.add(e.leadId); break;
      case "oferta_enviada": {
        m.ofertas++;
        const oferta = (e.dados as { oferta?: string } | null)?.oferta;
        if (oferta === "paga" && e.deliveryId) ofertaPagaEnviada.set(e.deliveryId, e.createdAt.getTime());
        break;
      }
      case "oferta_aceita": m.aceites++; if (e.deliveryId) aceiteTs.set(e.deliveryId, e.createdAt.getTime()); break;
      case "contato_entregue": m.entregas++; if (e.leadId) entreguesLeads.add(e.leadId); break;
      case "pagamento_confirmado": if (typeof e.valorCentavos === "number") m.receitaCentavos += e.valorCentavos; break;
      case "fechamento_respondido": {
        m.fechamentos++;
        if ((e.dados as { resposta?: string } | null)?.resposta === "FECHOU") {
          m.fechamentosFechou++;
          if (typeof e.valorCentavos === "number" && e.valorCentavos > 0) ticket.push(e.valorCentavos);
        }
        break;
      }
    }
  }
  // Atendimento: consentidos cujo lead teve contato entregue / consentidos.
  if (consentidosLeads.size) {
    let atendidos = 0;
    for (const lead of consentidosLeads) if (entreguesLeads.has(lead)) atendidos++;
    m.atendimento = atendidos / consentidosLeads.size;
  }
  // Mediana até o aceite: por oferta paga com par enviada→aceita.
  const tempos: number[] = [];
  for (const [deliveryId, aceite] of aceiteTs) {
    const enviada = ofertaPagaEnviada.get(deliveryId);
    if (enviada != null && aceite >= enviada) tempos.push(Math.round((aceite - enviada) / 1000));
  }
  m.medianaAceiteSeg = mediana(tempos);
  m.ticketMedioCentavos = ticket.length ? Math.round(ticket.reduce((s, n) => s + n, 0) / ticket.length) : null;
  return m;
}
