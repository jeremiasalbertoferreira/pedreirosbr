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

export type OrigemNota = "PAGAMENTO_AVULSO" | "MENSALIDADE" | "RECARGA_ANUNCIO";

/**
 * Registra (idempotente) a pendência de NFS-e de um pagamento confirmado. `paymentId` é único: repetir o
 * webhook não duplica. Estado inicial PENDENTE = aguardando emissão manual pelo contador. Devolve se criou agora.
 * Fase 20: a recarga de anúncio (RECARGA_ANUNCIO) não tem profissional — tem anuncianteId; nesse caso
 * professionalId fica nulo. As origens antigas continuam com professionalId.
 */
export async function registrarNotaFiscal(db: Db, dados: { origem: OrigemNota; paymentId: string; valorCentavos: number; professionalId?: string | null; anuncianteId?: string | null }): Promise<boolean> {
  const r = await db.notaFiscal.createMany({ data: [{
    origem: dados.origem, paymentId: dados.paymentId, valorCentavos: dados.valorCentavos,
    professionalId: dados.professionalId ?? null, anuncianteId: dados.anuncianteId ?? null, estado: "PENDENTE",
  }], skipDuplicates: true });
  return r.count > 0;
}
