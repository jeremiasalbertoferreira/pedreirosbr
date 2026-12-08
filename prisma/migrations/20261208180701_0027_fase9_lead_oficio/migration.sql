-- Fase 9 (roteamento por regra): ofício OPCIONAL do pedido, usado só no matching por ofício.
-- Aditiva e segura em produção: coluna nova e nula (sem default, sem reescrita de linhas existentes).
-- Nenhuma via de produção a preenche ainda; nulo = sem filtro de ofício (comportamento atual).

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "oficio" TEXT;
