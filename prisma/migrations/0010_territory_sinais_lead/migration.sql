-- Contador interno de sinais de pedido (eventos "lead") usado só no limiar de substância
-- do organismo (paginaAtiva/assinaturaAtiva). Nunca é exibido. Aditiva: nasce com o valor
-- atual de "leads", para a substância de cada cidade não mudar no deploy.
-- Rollback: ALTER TABLE "Territory" DROP COLUMN "sinaisLead";
ALTER TABLE "Territory" ADD COLUMN "sinaisLead" INTEGER NOT NULL DEFAULT 0;
UPDATE "Territory" SET "sinaisLead" = "leads";
