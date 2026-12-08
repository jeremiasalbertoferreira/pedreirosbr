-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "dadosApagadosEm" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NotaFiscal" (
    "id" TEXT NOT NULL,
    "origem" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "valorCentavos" INTEGER NOT NULL,
    "professionalId" TEXT NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'PENDENTE_CONFIG',
    "numero" TEXT,
    "emitidaEm" TIMESTAMP(3),
    "erro" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotaFiscal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NotaFiscal_paymentId_key" ON "NotaFiscal"("paymentId");

-- CreateIndex
CREATE INDEX "NotaFiscal_estado_createdAt_idx" ON "NotaFiscal"("estado", "createdAt");
