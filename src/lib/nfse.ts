/**
 * NFS-e — só o REGISTRO de pendências (fase 6). Decisão do dono (08/12/2026): as notas são emitidas
 * MANUALMENTE com o contador. O código NÃO emite nota automaticamente, NÃO chama rede e NÃO pede
 * configuração fiscal. Ele apenas registra, de forma idempotente, uma linha em `NotaFiscal` quando o
 * webhook do Asaas confirma um pagamento, para o contador emitir à mão (Emissor Nacional) e dar baixa.
 *
 * NUNCA grava CPF/CNPJ (já está no Asaas) nem telefone de cliente.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export type OrigemNota = "PAGAMENTO_AVULSO" | "MENSALIDADE";

/**
 * Registra (idempotente) a pendência de NFS-e de um pagamento confirmado. `paymentId` é único: repetir o
 * webhook não duplica. Estado inicial PENDENTE = aguardando emissão manual pelo contador. Devolve se criou agora.
 */
export async function registrarNotaFiscal(db: Db, dados: { origem: OrigemNota; paymentId: string; valorCentavos: number; professionalId: string }): Promise<boolean> {
  const r = await db.notaFiscal.createMany({ data: [{ ...dados, estado: "PENDENTE" }], skipDuplicates: true });
  return r.count > 0;
}
