-- Fase 9 (consentimento do alcance): alcance de roteamento autorizado, congelado por pedido.
-- Aditiva e segura em produção: coluna nova e nula (sem default, sem reescrita de linhas existentes).
-- Nulo = pedido legado → só a mesma cidade (0 km), honrando o consentimento anterior.

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "alcanceKm" INTEGER;
