-- CreateTable
CREATE TABLE "LeadDelivery" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "estado" TEXT NOT NULL,
    "cobrancaEstado" TEXT,
    "customerId" TEXT,
    "paymentId" TEXT,
    "valorCentavos" INTEGER,
    "ofertaEnviadaEm" TIMESTAMP(3),
    "entregueEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LeadDelivery_paymentId_key" ON "LeadDelivery"("paymentId");

-- CreateIndex
CREATE INDEX "LeadDelivery_professionalId_tipo_estado_idx" ON "LeadDelivery"("professionalId", "tipo", "estado");

-- CreateIndex
CREATE INDEX "LeadDelivery_estado_updatedAt_idx" ON "LeadDelivery"("estado", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LeadDelivery_leadId_professionalId_key" ON "LeadDelivery"("leadId", "professionalId");

-- AddForeignKey
ALTER TABLE "LeadDelivery" ADD CONSTRAINT "LeadDelivery_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadDelivery" ADD CONSTRAINT "LeadDelivery_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Garantia central do consentimento singular do cliente: no máximo UMA entrega "ativa" por pedido.
-- Um pedido nunca é oferecido/entregue a dois profissionais ao mesmo tempo. Estados terminais
-- (RECUSADO | EXPIRADO | CANCELADO) liberam o pedido para ser oferecido ao próximo apto.
-- Índice parcial (não expresso no schema Prisma): a aplicação conta com ele como trava transacional.
CREATE UNIQUE INDEX "LeadDelivery_umAtivoPorLead" ON "LeadDelivery"("leadId")
  WHERE "estado" IN ('OFERECIDO', 'AGUARDANDO_PAGAMENTO', 'ENTREGUE');
