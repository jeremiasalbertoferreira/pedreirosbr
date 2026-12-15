-- AlterTable
ALTER TABLE "ExtraCompra" ALTER COLUMN "estado" SET DEFAULT 'AGUARDANDO_CONFIRMACAO';

-- Índice parcial único (fase 19, revisão): bloquear uma nova compra "em aberto" por (profissional, tipo),
-- agora incluindo AGUARDANDO_CONFIRMACAO (intenção antes do SIM) e REVIEW (em conciliação). Substitui o
-- índice anterior. Operação segura em produção (DROP/CREATE de índice; não altera dados).
DROP INDEX IF EXISTS "ExtraCompra_pendente_unica";
CREATE UNIQUE INDEX "ExtraCompra_pendente_unica"
  ON "ExtraCompra" ("professionalId", "tipo")
  WHERE "estado" IN ('AGUARDANDO_CONFIRMACAO', 'AGUARDANDO_CPF', 'EMITINDO', 'AGUARDANDO_PAGAMENTO', 'REVIEW');
