/**
 * Tarefas periódicas da vitrine de anúncios (fase 20), chamadas pelo worker interno:
 *  - renovação de patrocínio no fim do período (debita se renovacaoAutomatica e saldo; senão SEM_SALDO) —
 *    débito e transição na MESMA transação, sob trava da campanha, só se ainda ATIVA e vencida;
 *  - agregação diária de AnuncioEvento em AnuncioMetricaDia (idempotente, valores absolutos);
 *  - limpeza do HMAC de visitante após 48 h (mantém o evento, sem o pseudônimo);
 *  - limpeza de eventos brutos > 90 dias;
 *  - reconciliação: recarga EMITIDA há > 7 dias sem pagamento → só MARCA (FALHOU; o Pix pago depois ainda
 *    credita pelo webhook), nunca chama o Asaas.
 * A virada do orçamento diário é automática (gasto medido por dia SP a partir dos eventos). Com a vitrine
 * DESLIGADA (ADS_HABILITADO off) as RENOVAÇÕES não debitam (nada é servido); agregação/limpeza seguem.
 */
import { prisma } from "../db";
import { PATROCINIO_PERIODO_DIAS, diaSaoPaulo, adsHabilitado } from "./config";
import { aplicarLancamentoTx } from "./saldo";

function inicioDoDiaSP(dia: string): Date {
  const [a, m, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d, 3, 0, 0));
}

/** Renova patrocínios cujo período terminou. Débito + transição atômicos, sob trava; idempotente por período. */
export async function renovarPatrociniosDevidos(agora: Date = new Date()): Promise<number> {
  if (!adsHabilitado()) return 0; // vitrine desligada: não cobra renovação (nada é servido)
  const devidos = await prisma.anuncioCampanha.findMany({
    where: { tipo: { in: ["PATROCINIO_LOCAL", "PATROCINIO_CATEGORIA"] }, status: "ATIVA", periodoFim: { not: null, lte: agora } },
    select: { id: true }, take: 200,
  });
  let renovados = 0;
  for (const { id } of devidos) {
    const ok = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AnuncioCampanha" WHERE id = ${id} FOR UPDATE`;
      const c = await tx.anuncioCampanha.findUnique({ where: { id }, include: { criativo: true, anunciante: true } });
      // Pausa/encerramento concorrente ou período ainda vigente: não debita.
      if (!c || c.status !== "ATIVA" || !c.periodoFim || c.periodoFim > agora) return false;
      // Criativo que voltou à moderação / anunciante suspenso: não renova (não há o que veicular) → SEM_SALDO.
      if (c.criativo.status !== "APROVADO" || c.anunciante.status !== "ATIVO") { await tx.anuncioCampanha.update({ where: { id }, data: { status: "SEM_SALDO" } }); return false; }
      if (!c.renovacaoAutomatica) { await tx.anuncioCampanha.update({ where: { id }, data: { status: "SEM_SALDO" } }); return false; }
      const preco = c.precoMensalCentavos ?? 0;
      const novoInicio = c.periodoFim;
      const novoFim = new Date(novoInicio.getTime() + PATROCINIO_PERIODO_DIAS * 86400000);
      const ref = `${id}:${diaSaoPaulo(novoInicio)}`;
      const deb = await aplicarLancamentoTx(tx, { anuncianteId: c.anuncianteId, tipo: "DEBITO_MENSAL", valorCentavos: -Math.abs(preco), referencia: ref });
      if (!deb.ok) { await tx.anuncioCampanha.update({ where: { id }, data: { status: "SEM_SALDO" } }); return false; }
      await tx.anuncioCampanha.update({ where: { id }, data: { periodoInicio: novoInicio, periodoFim: novoFim } });
      return true;
    }).catch(() => false);
    if (ok) renovados++;
  }
  return renovados;
}

/** Agrega os eventos dos últimos dias completos em AnuncioMetricaDia (valores absolutos; idempotente). */
export async function agregarMetricasDia(agora: Date = new Date()): Promise<number> {
  const hoje = diaSaoPaulo(agora);
  let gravados = 0;
  for (let i = 1; i <= 3; i++) {
    const dia = diaSaoPaulo(new Date(inicioDoDiaSP(hoje).getTime() - i * 86400000));
    const inicio = inicioDoDiaSP(dia);
    const fim = new Date(inicio.getTime() + 86400000);
    const eventos = await prisma.anuncioEvento.groupBy({
      by: ["campanhaId", "posicao", "cidadeSlug", "tipo"],
      where: { createdAt: { gte: inicio, lt: fim } },
      _count: { _all: true }, _sum: { custoCentavos: true },
    });
    const mapa = new Map<string, { campanhaId: string; posicao: string; cidadeSlug: string; impressoes: number; cliques: number; contatos: number; gasto: number }>();
    for (const e of eventos) {
      const cidade = e.cidadeSlug ?? "";
      const k = `${e.campanhaId}|${e.posicao}|${cidade}`;
      const cur = mapa.get(k) ?? { campanhaId: e.campanhaId, posicao: e.posicao, cidadeSlug: cidade, impressoes: 0, cliques: 0, contatos: 0, gasto: 0 };
      if (e.tipo === "impressao") cur.impressoes += e._count._all;
      else if (e.tipo === "clique") { cur.cliques += e._count._all; cur.gasto += e._sum.custoCentavos ?? 0; }
      else if (e.tipo === "contato") cur.contatos += e._count._all;
      mapa.set(k, cur);
    }
    for (const v of mapa.values()) {
      await prisma.anuncioMetricaDia.upsert({
        where: { dia_campanhaId_posicao_cidadeSlug: { dia, campanhaId: v.campanhaId, posicao: v.posicao, cidadeSlug: v.cidadeSlug } },
        create: { dia, campanhaId: v.campanhaId, posicao: v.posicao, cidadeSlug: v.cidadeSlug, impressoes: v.impressoes, cliques: v.cliques, contatos: v.contatos, gastoCentavos: v.gasto },
        update: { impressoes: v.impressoes, cliques: v.cliques, contatos: v.contatos, gastoCentavos: v.gasto },
      }).catch(() => {});
      gravados++;
    }
  }
  return gravados;
}

/** Apaga o HMAC de visitante após 48 h (mantém o evento para os agregados; o pseudônimo não precisa persistir). */
export async function limparHashVisitante(agora: Date = new Date()): Promise<number> {
  const r = await prisma.anuncioEvento.updateMany({
    where: { visitanteHash: { not: null }, createdAt: { lt: new Date(agora.getTime() - 48 * 3600_000) } },
    data: { visitanteHash: null },
  });
  return r.count;
}

/** Remove eventos brutos com mais de 90 dias (os agregados diários são permanentes). */
export async function limparEventosAntigos(agora: Date = new Date()): Promise<number> {
  const r = await prisma.anuncioEvento.deleteMany({ where: { createdAt: { lt: new Date(agora.getTime() - 90 * 86400000) } } });
  return r.count;
}

/** Recarga EMITIDA há mais de 7 dias sem pagamento → FALHOU (só marca; o Pix pago depois ainda credita). */
export async function reconciliarRecargasAntigas(agora: Date = new Date()): Promise<number> {
  const r = await prisma.anuncioRecarga.updateMany({
    where: { estado: "EMITIDA", criadaEm: { lt: new Date(agora.getTime() - 7 * 86400000) } },
    data: { estado: "FALHOU" },
  });
  return r.count;
}

/** Roda todas as tarefas de anúncios. Nunca lança (engole erros internamente). */
export async function rodarWorkerAnuncios(agora: Date = new Date()): Promise<void> {
  try { await renovarPatrociniosDevidos(agora); } catch { /* não quebra o worker */ }
  try { await agregarMetricasDia(agora); } catch { /* idem */ }
  try { await limparHashVisitante(agora); } catch { /* idem */ }
  try { await limparEventosAntigos(agora); } catch { /* idem */ }
  try { await reconciliarRecargasAntigas(agora); } catch { /* idem */ }
}
