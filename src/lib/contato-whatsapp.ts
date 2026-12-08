import type { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Janela de atendimento do WhatsApp: a Meta só aceita texto livre nas 24 horas seguintes à
 * última mensagem que a pessoa enviou. Guardamos apenas o número e o instante da última
 * entrada — nunca o conteúdo — a cada mensagem recebida no webhook. Usado nas fases 3 e 4.
 */

/** Margem de segurança, em minutos, descontada das 24h: tratamos a janela como fechada um pouco antes. */
export const MARGEM_JANELA_MIN = 15;

/**
 * Registra a última entrada de um número. Só AVANÇA o instante: um reenvio do webhook ou um lote
 * fora de ordem (timestamp mais antigo) não regride nem reabre a janela. Idempotente por número.
 */
export async function registrarEntrada(db: Db, whatsapp: string, quando: Date = new Date()): Promise<void> {
  if (!whatsapp) return;
  // Relógio do remetente adiantado não pode abrir a janela: ignora instante no futuro.
  const agora = new Date();
  if (quando.getTime() > agora.getTime()) return;
  await db.contatoWhatsapp.upsert({
    where: { whatsapp },
    create: { whatsapp, ultimaEntradaEm: quando },
    update: {},
  });
  // Avança só quando o novo instante é mais recente que o guardado.
  await db.contatoWhatsapp.updateMany({
    where: { whatsapp, ultimaEntradaEm: { lt: quando } },
    data: { ultimaEntradaEm: quando },
  });
}

/**
 * A janela está aberta se a última entrada foi há menos de 24h, com margem de 15 minutos
 * (consideramos aberta só até 23h45 depois da última mensagem). Fail-closed: sem registro,
 * a janela está fechada.
 */
export async function janelaAberta(db: Db, whatsapp: string, agora: Date = new Date()): Promise<boolean> {
  if (!whatsapp) return false;
  const contato = await db.contatoWhatsapp.findUnique({ where: { whatsapp } });
  if (!contato) return false;
  const limiteMs = (24 * 60 - MARGEM_JANELA_MIN) * 60000;
  const decorrido = agora.getTime() - contato.ultimaEntradaEm.getTime();
  // Registro no futuro (relógio adiantado): diferença negativa NÃO abre a janela. Fail-closed.
  return decorrido >= 0 && decorrido < limiteMs;
}
