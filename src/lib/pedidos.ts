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

export async function contarPedidosAguardando(db: Db, territorySlug: string): Promise<number> {
  return db.lead.count({ where: filtroPedidosAguardando(territorySlug) });
}

/** A cidade tem um assinante ativo, apto a receber pedidos agora? */
export async function cidadeTemAssinanteAtivo(db: Db, territorySlug: string): Promise<boolean> {
  const seat = await db.territorySeat.findUnique({ where: { territorySlug } });
  if (!seat) return false;
  const professional = await db.professional.findUnique({ where: { id: seat.professionalId } });
  return !!professional?.verifiedAt && professional.status === "assinante";
}
