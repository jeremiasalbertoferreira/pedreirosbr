-- Fase 17: credencial de convite do recrutamento (distinta do codigo do operador), nullable e única.
-- Aditiva e segura para produção: coluna nova opcional; múltiplos NULL são permitidos no índice único.
ALTER TABLE "CandidatoCaptacao" ADD COLUMN "conviteToken" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "CandidatoCaptacao_conviteToken_key" ON "CandidatoCaptacao"("conviteToken");
