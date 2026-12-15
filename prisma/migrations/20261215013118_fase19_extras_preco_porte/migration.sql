-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "avisoPrecoPorteEm" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ExtraCompra" (
    "id" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "valorCentavos" INTEGER NOT NULL,
    "codigo" TEXT,
    "estado" TEXT NOT NULL DEFAULT 'AGUARDANDO_CPF',
    "paymentId" TEXT,
    "customerId" TEXT,
    "link" TEXT,
    "environment" TEXT,
    "emitidoEm" TIMESTAMP(3),
    "pagoEm" TIMESTAMP(3),
    "inicio" TIMESTAMP(3),
    "fim" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExtraCompra_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ExtraCompra_paymentId_key" ON "ExtraCompra"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "ExtraCompra_codigo_key" ON "ExtraCompra"("codigo");

-- CreateIndex
CREATE INDEX "ExtraCompra_professionalId_tipo_estado_idx" ON "ExtraCompra"("professionalId", "tipo", "estado");

-- CreateIndex
CREATE INDEX "ExtraCompra_tipo_estado_fim_idx" ON "ExtraCompra"("tipo", "estado", "fim");

-- AddForeignKey
ALTER TABLE "ExtraCompra" ADD CONSTRAINT "ExtraCompra_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Idempotência: no máximo UMA compra de extra PENDENTE (aguardando CPF/emissão/pagamento) por
-- (profissional, tipo). Índice parcial único (não representável no schema Prisma; criado aqui).
-- Compras ATIVO/terminais não entram: comprar de novo um extra ativo cria nova linha (estende o fim).
CREATE UNIQUE INDEX "ExtraCompra_pendente_unica"
  ON "ExtraCompra" ("professionalId", "tipo")
  WHERE "estado" IN ('AGUARDANDO_CPF', 'EMITINDO', 'AGUARDANDO_PAGAMENTO');
