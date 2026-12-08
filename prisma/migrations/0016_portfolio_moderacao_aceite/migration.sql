-- Fase 2: prévia privada de moderação, aceite de licença por WhatsApp e idempotência por mensagem.
-- Aditivo e seguro para produção com dados: só colunas novas nulas e índice único sobre elas.
ALTER TABLE "ProfilePhoto" ADD COLUMN     "mensagemId" TEXT,
ADD COLUMN     "previewTokenHash" TEXT,
ADD COLUMN     "previewTokenExpiraEm" TIMESTAMP(3);

-- Índice único: no Postgres, UNIQUE permite múltiplos NULL (uploads sem mensagem).
CREATE UNIQUE INDEX "ProfilePhoto_mensagemId_key" ON "ProfilePhoto"("mensagemId");
