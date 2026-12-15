/**
 * Servidor de anúncios (fase 20): escolhe NO MÁXIMO 1 peça para uma posição/contexto. Ordem de prioridade:
 *   1) patrocínio de categoria do serviço (só na posição "servico");
 *   2) patrocínio local da cidade (rodízio uniforme entre os ativos);
 *   3) leilão CPC de segundo preço entre campanhas elegíveis.
 *
 * NUNCA recebe nem usa dado pessoal: só posição, cidade (slug), serviço (slug) e faixa de porte. NUNCA
 * importa roteamento/distribuição/pedidos. Determinístico o suficiente para teste; o rodízio e o desempate
 * do leilão usam a contagem de eventos do dia (menos servido primeiro), com desempate estável por id.
 */
import { prisma } from "../db";
import { Prisma } from "@prisma/client";
import { distanciaEntreCidades } from "../roteamento";
import { adsCpcMinCentavos, diaSaoPaulo } from "./config";

export interface Contexto {
  posicao: string;
  cidade: string | null;
  servico: string | null;
  porte: string | null;
}

export interface PecaEscolhida {
  campanhaId: string;
  anuncianteId: string;
  criativoCodigo: string;
  titulo: string;
  texto: string;
  chamada: string;
  nomeAnunciante: string;
  temLogo: boolean;
  destinoTipo: string;
  precoCliqueCentavos: number;
  categoria: boolean; // patrocínio de categoria → rótulo "Oferecido por"
}

type CampanhaComRel = Prisma.AnuncioCampanhaGetPayload<{ include: { criativo: true; anunciante: true } }>;

/** A campanha está apta a servir (ATIVA, criativo APROVADO, anunciante ATIVO, posição inclui a pedida)? */
function aptaBase(c: CampanhaComRel, posicao: string): boolean {
  return c.status === "ATIVA" && c.criativo.status === "APROVADO" && c.anunciante.status === "ATIVO" &&
    c.posicoes.includes(posicao);
}

/** Segmentação de serviço e porte casa? (lista vazia = todos). Porte só restringe na posição materiais. */
function segmentacaoConteudoCasa(c: CampanhaComRel, ctx: Contexto): boolean {
  if (c.servicos.length > 0 && (!ctx.servico || !c.servicos.includes(ctx.servico))) return false;
  if (ctx.posicao === "materiais" && c.portes.length > 0 && (!ctx.porte || !c.portes.includes(ctx.porte))) return false;
  return true;
}

/** Segmentação geográfica casa? BRASIL sempre; UF igual; CIDADE igual; RAIO pela distância entre sedes. */
function geoCasa(c: CampanhaComRel, cidade: string | null): boolean {
  if (c.geoTipo === "BRASIL") return true;
  if (!cidade) return false;
  if (c.geoTipo === "UF") {
    const ufPagina = cidade.slice(-2).toUpperCase();
    return !!c.uf && c.uf.toUpperCase() === ufPagina;
  }
  if (c.geoTipo === "CIDADE") return c.cidadeSlug === cidade;
  if (c.geoTipo === "RAIO") {
    if (!c.cidadeSlug) return false;
    const d = distanciaEntreCidades(cidade, c.cidadeSlug);
    return d !== null && d <= (c.raioKm ?? 0);
  }
  return false;
}

/** Gasto cobrado HOJE (America/Sao_Paulo) de uma campanha, a partir dos eventos brutos. */
async function gastoHojeCentavos(campanhaId: string, agora: Date): Promise<number> {
  const inicio = inicioDoDiaSP(agora);
  const r = await prisma.anuncioEvento.aggregate({ _sum: { custoCentavos: true }, where: { campanhaId, cobrado: true, createdAt: { gte: inicio } } });
  return r._sum.custoCentavos ?? 0;
}

/** Impressões de HOJE por campanha (base do rodízio uniforme: menos EXIBIDO primeiro — não conta clique/contato). */
async function impressoesHoje(campanhaIds: string[], agora: Date): Promise<Map<string, number>> {
  const inicio = inicioDoDiaSP(agora);
  const rows = await prisma.anuncioEvento.groupBy({ by: ["campanhaId"], where: { campanhaId: { in: campanhaIds }, tipo: "impressao", createdAt: { gte: inicio } }, _count: { _all: true } });
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.campanhaId, r._count._all);
  return m;
}

function inicioDoDiaSP(agora: Date): Date {
  // Começo do dia em BRT (UTC-3): 03:00 UTC do mesmo dia-calendário SP.
  const dia = diaSaoPaulo(agora); // YYYY-MM-DD
  const [a, m, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d, 3, 0, 0));
}

/** CTR suavizado da campanha (período recente): (cliques+1)/(impressões+100). */
async function ctrSuavizado(campanhaId: string): Promise<number> {
  const [cliques, impressoes] = await Promise.all([
    prisma.anuncioEvento.count({ where: { campanhaId, tipo: "clique" } }),
    prisma.anuncioEvento.count({ where: { campanhaId, tipo: "impressao" } }),
  ]);
  return (cliques + 1) / (impressoes + 100);
}

function pecaDe(c: CampanhaComRel, precoCliqueCentavos: number): PecaEscolhida {
  return {
    campanhaId: c.id, anuncianteId: c.anuncianteId, criativoCodigo: c.criativo.codigo,
    titulo: c.criativo.titulo, texto: c.criativo.texto, chamada: c.criativo.chamada,
    nomeAnunciante: c.anunciante.nomeExibicao, temLogo: !!c.criativo.logoTamanho,
    destinoTipo: c.criativo.destinoTipo, precoCliqueCentavos, categoria: c.tipo === "PATROCINIO_CATEGORIA",
  };
}

/**
 * Escolhe a peça para o contexto, ou null (→ 204/sem anúncio). Não registra nada: a impressão só é contada
 * pelo POST /api/anuncios/impressao quando a peça fica visível. Preço do clique vai assinado no token.
 */
export async function escolherPeca(ctx: Contexto, agora: Date = new Date()): Promise<PecaEscolhida | null> {
  // Candidatas: todas as campanhas ATIVAS que incluem esta posição, com criativo/anunciante aptos.
  const candidatas = await prisma.anuncioCampanha.findMany({
    where: { status: "ATIVA", posicoes: { has: ctx.posicao }, criativo: { status: "APROVADO" }, anunciante: { status: "ATIVO" } },
    include: { criativo: true, anunciante: true },
  });
  const elegiveis = candidatas.filter((c) => aptaBase(c, ctx.posicao) && segmentacaoConteudoCasa(c, ctx) && geoCasa(c, ctx.cidade));
  if (!elegiveis.length) return null;

  // 1) Patrocínio de categoria (só posição servico): prioridade máxima.
  if (ctx.posicao === "servico") {
    const categoria = elegiveis.filter((c) => c.tipo === "PATROCINIO_CATEGORIA");
    if (categoria.length) {
      const escolhida = await menosServida(categoria, agora);
      return pecaDe(escolhida, 0); // patrocínio não cobra por clique
    }
  }

  // 2) Patrocínio local da cidade (rodízio uniforme). Uma entrada por ANUNCIANTE (o rodízio é por anunciante,
  // não por campanha) — defesa a mais além do "um local ativo por anunciante/cidade" garantido na ativação.
  const local = elegiveis.filter((c) => c.tipo === "PATROCINIO_LOCAL");
  if (local.length) {
    const porAnunciante = new Map<string, CampanhaComRel>();
    for (const c of local) if (!porAnunciante.has(c.anuncianteId)) porAnunciante.set(c.anuncianteId, c);
    const escolhida = await menosServida([...porAnunciante.values()], agora);
    return pecaDe(escolhida, 0);
  }

  // 3) Leilão CPC de segundo preço entre as CPC com saldo e orçamento diário disponível.
  const cpc: CampanhaComRel[] = [];
  for (const c of elegiveis.filter((x) => x.tipo === "CPC")) {
    const lance = c.lanceCentavos ?? 0;
    if (lance < adsCpcMinCentavos()) continue;
    if (c.anunciante.saldoCentavos < lance) continue; // saldo >= lance
    const gasto = await gastoHojeCentavos(c.id, agora);
    if (c.orcamentoDiarioCentavos != null && gasto >= c.orcamentoDiarioCentavos) continue; // orçamento esgotado
    cpc.push(c);
  }
  if (!cpc.length) return null;

  // Score = lance × CTR suavizado. Ordena desc; empate estável por id.
  const comScore = await Promise.all(cpc.map(async (c) => {
    const ctr = await ctrSuavizado(c.id);
    return { c, ctr, score: (c.lanceCentavos ?? 0) * ctr };
  }));
  comScore.sort((a, b) => b.score - a.score || (a.c.id < b.c.id ? -1 : 1));
  const vencedor = comScore[0];
  const segundo = comScore[1];
  const minC = adsCpcMinCentavos();
  let preco: number;
  if (!segundo) {
    preco = minC;
  } else {
    // preço = min(lance, ceil(score_2 / CTR_vencedor) + 1), piso = mínimo.
    const necessario = Math.ceil(segundo.score / vencedor.ctr) + 1;
    preco = Math.min(vencedor.c.lanceCentavos ?? minC, Math.max(minC, necessario));
  }
  preco = Math.max(minC, Math.min(preco, vencedor.c.lanceCentavos ?? preco));
  return pecaDe(vencedor.c, preco);
}

/**
 * Entre campanhas de patrocínio, a menos EXIBIDA hoje (rodízio uniforme). Empate: escolha ALEATÓRIA entre as
 * de menor contagem — assim nenhum patrocinador fica sempre à frente por ordem de id.
 */
async function menosServida(campanhas: CampanhaComRel[], agora: Date): Promise<CampanhaComRel> {
  if (campanhas.length === 1) return campanhas[0];
  const contagem = await impressoesHoje(campanhas.map((c) => c.id), agora);
  const min = Math.min(...campanhas.map((c) => contagem.get(c.id) ?? 0));
  const empatadas = campanhas.filter((c) => (contagem.get(c.id) ?? 0) === min);
  return empatadas[Math.floor(Math.random() * empatadas.length)];
}
