import type { Prisma, PrismaClient } from "@prisma/client";
import { ofertaVagaCidadeHabilitada, pedidosGratisLimite } from "./proposta";
import { disjuntorPausado } from "./disjuntor";
import { registrarEventoNegocio } from "./metricas/eventos";

/** Cobrança por cliente/assinatura ligada (réplica de asaas.cobrancaAutomaticaHabilitada, evitando ciclo de import). */
function cobrancaLigada(): boolean {
  return process.env.ASAAS_BILLING_ENABLED === "true" && !!process.env.ASAAS_API_KEY && ["sandbox", "production"].includes(process.env.ASAAS_ENV ?? "") && !disjuntorPausado();
}

/**
 * Prazo em que um pedido confirmado e autorizado pode ser entregue a um
 * profissional. É o mesmo prazo informado ao cliente na confirmação e ao
 * profissional antes de assinar; passou disso, o pedido não é mais repassado.
 */
export const JANELA_ENTREGA_DIAS = 7;

export function inicioDaJanelaDeEntrega(): Date {
  return new Date(Date.now() - JANELA_ENTREGA_DIAS * 86400000);
}

/** Pedido que pode ser entregue agora: confirmado, autorizado, dentro do prazo e ainda sem destino. */
export function filtroPedidosAguardando(territorySlug: string): Prisma.LeadWhereInput {
  return {
    territorySlug, verifiedAt: { not: null }, consentAt: { not: null },
    deliveryState: "WAITING_PROFESSIONAL", createdAt: { gte: inicioDaJanelaDeEntrega() },
  };
}

type Db = PrismaClient | Prisma.TransactionClient;

/** Pedidos aguardando, contados por pessoa (telefone distinto): pedido repetido não infla o número. */
export async function contarPedidosAguardando(db: Db, territorySlug: string): Promise<number> {
  const pessoas = await db.lead.findMany({ where: filtroPedidosAguardando(territorySlug), distinct: ["whatsapp"], select: { whatsapp: true } });
  return pessoas.length;
}

/**
 * Estados de quem pediu profissional. Lista POSITIVA: estado novo ou desconhecido
 * não conta (fail-closed). Ficam fora por construção: PENDING_VERIFICATION,
 * NOT_REQUESTED (só pediu cópia do orçamento), REVOKED (SAIR) e DUPLICATE.
 * EXPIRED conta como pedido válido no histórico (a procura existiu), mas nunca é
 * entregue: passou dos JANELA_ENTREGA_DIAS sem destino.
 * Espelhada em scripts/reconciliar-contadores.cjs (há teste de paridade).
 */
export const ESTADOS_PEDIDO_VALIDO = ["WAITING_PROFESSIONAL", "QUEUED", "DELIVERED", "REVIEW", "EXPIRED"] as const;

function desde(dias: number | null): Prisma.LeadWhereInput {
  return dias ? { createdAt: { gte: new Date(Date.now() - dias * 86400000) } } : {};
}

/** Pedido válido: telefone confirmado, repasse autorizado e pediu profissional. `dias: null` = desde sempre. */
export function filtroPedidosValidos(territorySlug: string, opts: { dias: number | null }): Prisma.LeadWhereInput {
  return {
    territorySlug, verifiedAt: { not: null }, consentAt: { not: null },
    deliveryState: { in: [...ESTADOS_PEDIDO_VALIDO] }, ...desde(opts.dias),
  };
}

/**
 * Fonte única de qualquer número de demanda: pessoas (telefones distintos) com
 * pedido válido na cidade. A mesma pessoa pedindo três vezes é um pedido.
 */
export async function contarPedidosValidos(db: Db, territorySlug: string, opts: { dias: number | null }): Promise<number> {
  const pessoas = await db.lead.findMany({ where: filtroPedidosValidos(territorySlug, opts), distinct: ["whatsapp"], select: { whatsapp: true } });
  return pessoas.length;
}

/** Quem confirmou o telefone mas só pediu cópia do orçamento. Nunca entra em número de demanda. */
export async function contarSoCopia(db: Db, territorySlug: string, opts: { dias: number | null }): Promise<number> {
  const pessoas = await db.lead.findMany({
    where: { territorySlug, verifiedAt: { not: null }, deliveryState: "NOT_REQUESTED", ...desde(opts.dias) },
    distinct: ["whatsapp"], select: { whatsapp: true },
  });
  return pessoas.length;
}

/**
 * Marca como EXPIRED os pedidos que ainda aguardavam profissional e passaram do prazo de
 * entrega (JANELA_ENTREGA_DIAS). Pedido expirado nunca é repassado e os dados não vão a
 * ninguém; continua contando como pedido válido no histórico. Idempotente. Devolve quantos marcou.
 */
export async function expirarPedidosAntigos(db: Db): Promise<number> {
  // Captura os ids que vão expirar para o funil (fase 7), antes de marcá-los — sem PII.
  const vencidos = await db.lead.findMany({
    where: { deliveryState: "WAITING_PROFESSIONAL", createdAt: { lt: inicioDaJanelaDeEntrega() } },
    select: { id: true, territorySlug: true },
  });
  const r = await db.lead.updateMany({
    where: { deliveryState: "WAITING_PROFESSIONAL", createdAt: { lt: inicioDaJanelaDeEntrega() } },
    data: { deliveryState: "EXPIRED" },
  });
  for (const l of vencidos) await registrarEventoNegocio({ tipo: "pedido_expirado", territorySlug: l.territorySlug, leadId: l.id });
  return r.count;
}

/** Grava Territory.leads a partir da tabela Lead (nunca por incremento). Não cria território. */
export async function recontarLeadsTerritorio(db: Db, territorySlug: string): Promise<number> {
  const pessoas = await contarPedidosValidos(db, territorySlug, { dias: null });
  await db.territory.updateMany({ where: { slug: territorySlug }, data: { leads: pessoas } });
  return pessoas;
}

/**
 * A cidade tem um profissional apto a receber pedidos AGORA? Modelo novo (padrão): qualquer
 * profissional verificado com recebePedidos ligado na cidade — grátis, pago ou assinante, não há
 * exclusividade. Só com a oferta antiga ligada (OFERTA_VAGA_CIDADE_ENABLED=true) vale a regra legada
 * por assento (assinante com recebimento não pausado). Assim a confirmação ao cliente é honesta.
 */
export async function cidadeTemAssinanteAtivo(db: Db, territorySlug: string): Promise<boolean> {
  if (!ofertaVagaCidadeHabilitada()) {
    const aptos = await db.professional.findMany({
      where: { territorySlug, verifiedAt: { not: null }, recebePedidos: true }, select: { id: true, status: true },
    });
    if (!aptos.length) return false;
    // Com a cobrança ligada, qualquer apto recebe (grátis, assinante ou oferta paga).
    if (cobrancaLigada()) return true;
    // Cobrança desligada: só recebe quem é assinante em dia ou ainda tem clientes grátis.
    if (aptos.some(a => a.status === "assinante")) return true;
    const limite = pedidosGratisLimite();
    for (const a of aptos) {
      const usados = await db.leadDelivery.count({ where: { professionalId: a.id, tipo: "GRATIS", estado: "ENTREGUE" } });
      if (usados < limite) return true;
    }
    return false;
  }
  const seat = await db.territorySeat.findUnique({ where: { territorySlug } });
  if (!seat) return false;
  const professional = await db.professional.findUnique({ where: { id: seat.professionalId } });
  return !!professional?.verifiedAt && professional.status === "assinante" && professional.recebePedidos;
}
