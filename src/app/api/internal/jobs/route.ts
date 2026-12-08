import { NextRequest, NextResponse } from "next/server";
import { segredoIgual } from "../../../../lib/webhook-security";
import { prisma } from "../../../../lib/db";
import { processarOutbox } from "../../../../lib/outbox";
import { distribuirLead } from "../../../../lib/distribuicao";
import { expirarConvites, notificarFilaCidade } from "../../../../lib/fila";
import { processarInadimplencia } from "../../../../lib/asaas";
import { inicioDaJanelaDeEntrega, expirarPedidosAntigos } from "../../../../lib/pedidos";
import { limparAguardandoExpiradas } from "../../../../lib/perfil-publico/fotos";

export async function POST(req: NextRequest) {
  if (!segredoIgual(req.headers.get("authorization"), process.env.INTERNAL_JOB_TOKEN ? `Bearer ${process.env.INTERNAL_JOB_TOKEN}` : undefined)) return NextResponse.json({ ok: false }, { status: 403 });
  try {
    await processarInadimplencia();
    // Pedido que passou do prazo de entrega vira EXPIRED: nunca é repassado e os dados não vão a ninguém.
    await expirarPedidosAntigos(prisma);
    const leads = await prisma.lead.findMany({ where: { verifiedAt: { not: null }, consentAt: { not: null }, deliveryState: "WAITING_PROFESSIONAL", createdAt: { gte: inicioDaJanelaDeEntrega() } }, orderBy: { createdAt: "asc" }, take: 50 });
    for (const lead of leads) await distribuirLead({ leadId: lead.id });
    await expirarConvites();
    const cities = await prisma.territory.findMany({ where: { assinaturaAtiva: true }, take: 100 });
    for (const city of cities) await notificarFilaCidade(city.slug);
    const result = await processarOutbox();
    await prisma.requestLimit.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.verificationRequest.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 86400000) } } });
    await prisma.messageDelivery.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 30 * 86400000) } } });
    // Janela de 24h: registro de contato sem utilidade (mais de 2 dias) é apagado. Guarda só número e instante.
    await prisma.contatoWhatsapp.deleteMany({ where: { ultimaEntradaEm: { lt: new Date(Date.now() - 2 * 86400000) } } });
    // Fotos aguardando aceite (sem o SIM) por mais de 24h: apaga os bytes do banco, mantém a auditoria.
    await limparAguardandoExpiradas();
    // Pedido que nunca foi confirmado pelo WhatsApp não tem finalidade: o telefone é apagado em 7 dias.
    await prisma.lead.deleteMany({ where: { verifiedAt: null, createdAt: { lt: new Date(Date.now() - 7 * 86400000) } } });
    // Medição de origem/cliques: sem identificador, mas não precisa ficar para sempre. Guardada por 13 meses.
    await prisma.eventoTrafego.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 395 * 86400000) } } });
    // Sinal de vida: /api/health e o diagnóstico mostram quando o worker rodou pela última vez.
    const agora = new Date().toISOString();
    await prisma.systemState.upsert({ where: { key: "jobs:lastRunAt" }, create: { key: "jobs:lastRunAt", value: agora }, update: { value: agora } });
    return NextResponse.json({ ok: true, ...result });
  } catch { return NextResponse.json({ ok: false }, { status: 503 }); }
}
