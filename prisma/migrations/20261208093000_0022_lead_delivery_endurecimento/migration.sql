-- Endurecimento do LeadDelivery (fase 3): vínculo financeiro preservado, ambiente gravado,
-- estado ENVIANDO (reserva de grátis não confirmada) e UMA oferta paga ativa por profissional.
-- Aditiva e segura em produção (tabela nova em 0019, sem dados em produção ainda).

-- Ambiente Asaas da cobrança avulsa (o webhook exige igualdade).
ALTER TABLE "LeadDelivery" ADD COLUMN "environment" TEXT;

-- FKs: CASCADE -> RESTRICT, para não apagar o vínculo financeiro ao remover lead/profissional.
ALTER TABLE "LeadDelivery" DROP CONSTRAINT "LeadDelivery_leadId_fkey";
ALTER TABLE "LeadDelivery" ADD CONSTRAINT "LeadDelivery_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LeadDelivery" DROP CONSTRAINT "LeadDelivery_professionalId_fkey";
ALTER TABLE "LeadDelivery" ADD CONSTRAINT "LeadDelivery_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- O estado ENVIANDO (grátis/assinatura reservado, ainda não confirmado pela Meta) também ocupa o pedido.
DROP INDEX "LeadDelivery_umAtivoPorLead";
CREATE UNIQUE INDEX "LeadDelivery_umAtivoPorLead" ON "LeadDelivery"("leadId")
  WHERE "estado" IN ('ENVIANDO', 'OFERECIDO', 'AGUARDANDO_PAGAMENTO', 'ENTREGUE');

-- No máximo UMA oferta PAGA ativa por profissional (QUERO ESTE sem ambiguidade).
CREATE UNIQUE INDEX "LeadDelivery_umaOfertaPagaPorProfissional" ON "LeadDelivery"("professionalId")
  WHERE "tipo" = 'PAGO' AND "estado" IN ('OFERECIDO', 'AGUARDANDO_PAGAMENTO');
