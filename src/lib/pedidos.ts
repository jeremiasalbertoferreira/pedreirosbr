import type { Prisma, PrismaClient } from "@prisma/client";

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
 * Espelhada em scripts/reconciliar-contadores.cjs (há teste de paridade).
 */
export const ESTADOS_PEDIDO_VALIDO = ["WAITING_PROFESSIONAL", "QUEUED", "DELIVERED", "REVIEW"] as const;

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

/** Grava Territory.leads a partir da tabela Lead (nunca por incremento). Não cria território. */
export async function recontarLeadsTerritorio(db: Db, territorySlug: string): Promise<number> {
  const pessoas = await contarPedidosValidos(db, territorySlug, { dias: null });
  await db.territory.updateMany({ where: { slug: territorySlug }, data: { leads: pessoas } });
  return pessoas;
}

/** A cidade tem um assinante ativo, apto a receber pedidos agora? */
export async function cidadeTemAssinanteAtivo(db: Db, territorySlug: string): Promise<boolean> {
  const seat = await db.territorySeat.findUnique({ where: { territorySlug } });
  if (!seat) return false;
  const professional = await db.professional.findUnique({ where: { id: seat.professionalId } });
  return !!professional?.verifiedAt && professional.status === "assinante";
}
