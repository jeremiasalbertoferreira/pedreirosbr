-- Fase 18: token aleatório da lista de materiais do pedido (página pública /lista/[codigo]).
-- Aditiva e segura para produção: coluna nova opcional; múltiplos NULL são permitidos no índice único.
ALTER TABLE "Lead" ADD COLUMN "listaToken" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Lead_listaToken_key" ON "Lead"("listaToken");
