-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "indicadoPorProfessionalId" TEXT;

-- CreateTable
CREATE TABLE "CreditoMovimento" (
    "id" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "deliveryId" TEXT,
    "chave" TEXT,
    "motivo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditoMovimento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Experimento" (
    "chave" TEXT NOT NULL,
    "ligado" BOOLEAN NOT NULL DEFAULT false,
    "percentualHoldout" INTEGER NOT NULL DEFAULT 10,
    "config" JSONB,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Experimento_pkey" PRIMARY KEY ("chave")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreditoMovimento_deliveryId_key" ON "CreditoMovimento"("deliveryId");

-- CreateIndex
CREATE UNIQUE INDEX "CreditoMovimento_chave_key" ON "CreditoMovimento"("chave");

-- CreateIndex
CREATE INDEX "CreditoMovimento_professionalId_createdAt_idx" ON "CreditoMovimento"("professionalId", "createdAt");

-- AddForeignKey
ALTER TABLE "CreditoMovimento" ADD CONSTRAINT "CreditoMovimento_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
