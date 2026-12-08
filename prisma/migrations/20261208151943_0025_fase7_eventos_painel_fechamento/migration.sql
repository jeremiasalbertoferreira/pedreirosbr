-- AlterTable
ALTER TABLE "LeadDelivery" ADD COLUMN     "fechamentoEstado" TEXT,
ADD COLUMN     "fechamentoPerguntadoEm" TIMESTAMP(3),
ADD COLUMN     "fechamentoRespondidoEm" TIMESTAMP(3),
ADD COLUMN     "fechamentoResposta" TEXT,
ADD COLUMN     "fechamentoValorCentavos" INTEGER;

-- CreateTable
CREATE TABLE "Evento" (
    "id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "territorySlug" TEXT,
    "oficio" TEXT NOT NULL DEFAULT 'pedreiro',
    "leadId" TEXT,
    "professionalId" TEXT,
    "deliveryId" TEXT,
    "valorCentavos" INTEGER,
    "dados" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Evento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PainelSession" (
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PainelSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX "Evento_tipo_createdAt_idx" ON "Evento"("tipo", "createdAt");

-- CreateIndex
CREATE INDEX "Evento_territorySlug_createdAt_idx" ON "Evento"("territorySlug", "createdAt");

-- CreateIndex
CREATE INDEX "PainelSession_expiresAt_idx" ON "PainelSession"("expiresAt");

-- CreateIndex
CREATE INDEX "LeadDelivery_estado_entregueEm_idx" ON "LeadDelivery"("estado", "entregueEm");
