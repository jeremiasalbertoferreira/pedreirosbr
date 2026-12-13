-- AlterTable
ALTER TABLE "CandidatoCaptacao" ADD COLUMN     "conteudoObtidoEm" TIMESTAMP(3),
ADD COLUMN     "professionalId" TEXT;

-- CreateIndex
CREATE INDEX "CandidatoCaptacao_status_conteudoObtidoEm_idx" ON "CandidatoCaptacao"("status", "conteudoObtidoEm");

-- AddForeignKey
ALTER TABLE "CandidatoCaptacao" ADD CONSTRAINT "CandidatoCaptacao_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE SET NULL ON UPDATE CASCADE;
