import { prisma } from "./db";
import { getCidade } from "./data/cidades";
import { filtroPedidosAguardando, inicioDaJanelaDeEntrega, recontarLeadsTerritorio } from "./pedidos";
import { ofertaVagaCidadeHabilitada } from "./proposta";
import { distribuirLeadModeloNovo } from "./modelo-novo";
import { podeRepassar } from "./repasse";

/** Teto de pedidos entregues a um assinante em 24 horas. O excedente espera o dia seguinte, dentro do prazo de entrega. */
export function tetoDiarioDePedidos(): number {
  const n = Number(process.env.PEDIDOS_POR_DIA_MAX ?? "10");
  return Number.isInteger(n) && n >= 1 ? n : 10;
}

/**
 * Entrega um pedido a um profissional. Modelo novo (padrão): per-profissional, grátis → pago → assinatura,
 * sem vaga/assento (lib/modelo-novo.ts). Só com a oferta antiga ligada (OFERTA_VAGA_CIDADE_ENABLED=true)
 * vale o fluxo legado por assento abaixo, honrado para assinaturas de território já existentes.
 */
export async function distribuirLead(opts: { leadId: string }) {
  if (!ofertaVagaCidadeHabilitada()) return distribuirLeadModeloNovo(opts.leadId);
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: opts.leadId } });
  // Trava única de repasse (fase 6): consentimento vivo, dentro de 7 dias, não revogado/expirado, telefone não apagado.
  if (!podeRepassar(lead)) return { distribuido: false, motivo: "sem_consentimento_confirmado" };
  const seat = await prisma.territorySeat.findUnique({ where: { territorySlug: lead.territorySlug } });
  if (!seat) return { distribuido: false, motivo: "sem_assinante" };
  const professional = await prisma.professional.findUnique({ where: { id: seat.professionalId } });
  if (!professional?.verifiedAt || professional.status !== "assinante") return { distribuido: false, motivo: "sem_assinante" };
  // PARAR PEDIDOS pausa a entrega sem mexer na assinatura: o pedido segue aguardando (não é consumido).
  if (!professional.recebePedidos) return { distribuido: false, motivo: "recebimento_pausado" };
  // O mesmo telefone pedindo de novo na mesma cidade não vira um segundo pedido pago pelo assinante.
  const repetido = await prisma.lead.findFirst({ where: {
    id: { not: lead.id }, whatsapp: lead.whatsapp, territorySlug: lead.territorySlug,
    deliveryState: { in: ["QUEUED", "DELIVERED"] }, createdAt: { gte: inicioDaJanelaDeEntrega() },
  }, select: { id: true } });
  if (repetido) {
    await prisma.lead.updateMany({ where: { id: lead.id, deliveryState: "WAITING_PROFESSIONAL" }, data: { deliveryState: "DUPLICATE" } });
    await recontarLeadsTerritorio(prisma, lead.territorySlug);
    return { distribuido: false, motivo: "pedido_repetido" };
  }
  // Uma enxurrada de pedidos não chega de uma vez ao assinante; o que passa do teto fica aguardando.
  const enviadosHoje = await prisma.outboundMessage.count({ where: {
    recipient: professional.whatsapp, kind: "LEAD", createdAt: { gte: new Date(Date.now() - 86400000) },
  } });
  if (enviadosHoje >= tetoDiarioDePedidos()) return { distribuido: false, motivo: "teto_diario" };
  const city = getCidade(lead.territorySlug);
  const snapshot = lead.resultado as { summary?: string } | null;
  // O modelo aprovado diz "agora há pouco": pedido de dias anteriores leva a data no resumo.
  const antigo = Date.now() - lead.createdAt.getTime() > 6 * 3600000;
  const data = lead.createdAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const summary = `${snapshot?.summary ?? lead.servico}${antigo ? ` (pedido feito em ${data})` : ""}`;
  const enfileirado = await prisma.$transaction(async tx => {
    const elegivel = await tx.lead.updateMany({
      where: { id: lead.id, ...filtroPedidosAguardando(lead.territorySlug), distribuido: false },
      data: { deliveryState: "QUEUED" },
    });
    if (!elegivel.count) return false;
    await tx.outboundMessage.upsert({ where: { key: `lead:${lead.id}` }, create: {
      key: `lead:${lead.id}`, recipient: professional.whatsapp, kind: "LEAD", payload: {
        leadId: lead.id, professionalId: professional.id, city: city ? `${city.nome}/${city.uf}` : lead.territorySlug,
        summary, phone: lead.whatsapp,
      },
    }, update: {} });
    return true;
  });
  return { distribuido: lead.distribuido, motivo: enfileirado ? "enfileirado" : "pedido_indisponivel" };
}
