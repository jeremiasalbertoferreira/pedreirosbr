import { NextResponse } from "next/server";
import { prisma } from "../../../lib/db";
import { lerEstadoSonda, situacaoPublicaWhatsapp } from "../../../lib/metricas/whatsapp-sonda";
export const dynamic = "force-dynamic";

/** Minutos sem execução a partir dos quais o worker é considerado parado (ele roda a cada minuto). */
const WORKER_PARADO_MIN = 10;

/**
 * 200 enquanto o banco responde, para o healthcheck do container não reiniciar a
 * aplicação por causa do agendador. O campo `worker` diz se as entregas, convites e
 * limpezas estão rodando: "parado" pede conferência do agendador no Coolify.
 *
 * `whatsapp` resume a última sondagem da Meta (whatsapp-sonda.ts): "ok", "falha", "nao_verificado" ou
 * "nao_configurado". Não muda o código da resposta nem o `ok`: é informação, não critério de reinício. O
 * motivo da falha fica só no diagnóstico autenticado (/api/internal/operations).
 */
export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const ultima = await prisma.systemState.findUnique({ where: { key: "jobs:lastRunAt" } }).catch(() => null);
    const minutos = ultima ? Math.floor((Date.now() - Date.parse(ultima.value)) / 60000) : null;
    const worker = minutos === null ? "nunca_executou" : minutos > WORKER_PARADO_MIN ? "parado" : "ok";
    const whatsapp = situacaoPublicaWhatsapp(await lerEstadoSonda(prisma).catch(() => null));
    return NextResponse.json({ ok: true, worker, workerMinutosDesdeUltimaExecucao: minutos, whatsapp }, { headers: { "Cache-Control": "no-store" } });
  } catch { return NextResponse.json({ ok: false }, { status: 503 }); }
}
