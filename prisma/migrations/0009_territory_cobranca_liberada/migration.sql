-- Liberação manual da cobrança por cidade, mesmo abaixo da demanda mínima. Aditiva.
-- Rollback: ALTER TABLE "Territory" DROP COLUMN "cobrancaLiberadaEm";
ALTER TABLE "Territory" ADD COLUMN "cobrancaLiberadaEm" TIMESTAMP(3);
