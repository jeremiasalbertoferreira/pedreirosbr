import type { Prisma, PrismaClient } from "@prisma/client";
import { contarPedidosValidos, contarSoCopia } from "./pedidos";

type Db = PrismaClient | Prisma.TransactionClient;

/** Inteiro dentro da faixa, ou o padrão. Nunca parseInt: "3abc" e "0" caem no padrão (fail-closed). */
function inteiroEntre(valor: string | undefined, min: number, max: number, padrao: number): number {
  if (valor === undefined || valor.trim() === "") return padrao;
  const n = Number(valor);
  return Number.isInteger(n) && n >= min && n <= max ? n : padrao;
}

/** Pedidos válidos exigidos na janela para a cidade receber convite ou oferta. */
export function demandaMinimaPedidos(): number {
  return inteiroEntre(process.env.COBRANCA_DEMANDA_MINIMA_PEDIDOS, 1, 100000, 3);
}

/** Janela, em dias, em que os pedidos válidos são contados. */
export function demandaJanelaDias(): number {
  return inteiroEntre(process.env.COBRANCA_DEMANDA_JANELA_DIAS, 1, 365, 30);
}

/** Cidades liberadas manualmente pela variável COBRANCA_CIDADES_LIBERADAS (slugs separados por vírgula). */
export function cidadesLiberadasPorVariavel(): Set<string> {
  return new Set((process.env.COBRANCA_CIDADES_LIBERADAS ?? "").split(",")
    .map(s => s.trim().toLowerCase()).filter(s => /^[a-z0-9-]+$/.test(s)));
}

export interface DemandaCidade {
  pedidosValidos: number;
  soCopia: number;
  minimo: number;
  janelaDias: number;
  liberada: boolean;
  motivo: "demanda" | "manual" | null;
  origemManual: "variavel" | "banco" | null;
}

/**
 * Portão de demanda da cobrança: a cidade só recebe convite ou oferta quando reúne
 * o mínimo de pedidos válidos na janela, ou quando o operador a liberou à mão
 * (variável ou Territory.cobrancaLiberadaEm). Não abre cidade nem cria pedido.
 */
export async function avaliarDemandaCidade(db: Db, territorySlug: string): Promise<DemandaCidade> {
  const minimo = demandaMinimaPedidos();
  const janelaDias = demandaJanelaDias();
  // Sequencial: pode rodar dentro de uma transação interativa.
  const pedidosValidos = await contarPedidosValidos(db, territorySlug, { dias: janelaDias });
  const soCopia = await contarSoCopia(db, territorySlug, { dias: janelaDias });
  const territorio = await db.territory.findUnique({ where: { slug: territorySlug }, select: { cobrancaLiberadaEm: true } });
  const origemManual = cidadesLiberadasPorVariavel().has(territorySlug) ? "variavel"
    : territorio?.cobrancaLiberadaEm ? "banco" : null;
  const porDemanda = pedidosValidos >= minimo;
  return {
    pedidosValidos, soCopia, minimo, janelaDias,
    liberada: porDemanda || !!origemManual,
    motivo: porDemanda ? "demanda" : origemManual ? "manual" : null,
    origemManual,
  };
}

/** Estados de cancelamento que tiram a vida de uma reserva (o encerramento já foi enviado ao Asaas). */
export const CANCELAMENTO_ENCERRA_RESERVA = ["SUBMITTED", "CONFIRMED"] as const;

/**
 * Reserva VIVA: existe, não está CANCELLED e o cancelamento não foi enviado nem confirmado.
 * Vale em qualquer cidade e ambiente; quem tem reserva viva não volta à fila pelo portão.
 */
export function reservaViva(reserva: { state: string; cancellationState: string | null } | null): boolean {
  return !!reserva && reserva.state !== "CANCELLED" &&
    !(CANCELAMENTO_ENCERRA_RESERVA as readonly string[]).includes(reserva.cancellationState ?? "");
}

/**
 * Só uma reserva VIVA, da MESMA cidade e do mesmo ambiente dispensa o portão (quem já está
 * no meio do fluxo continua recebendo o link). Reserva cancelada, com cancelamento enviado
 * ou confirmado, de outra cidade ou de outro ambiente não dispensa nada.
 */
export function reservaDispensaPortao(
  reserva: { state: string; cancellationState: string | null; territorySlug: string; environment: string } | null,
  territorySlug: string,
): boolean {
  return !!reserva && reservaViva(reserva) &&
    reserva.territorySlug === territorySlug && reserva.environment === process.env.ASAAS_ENV;
}
