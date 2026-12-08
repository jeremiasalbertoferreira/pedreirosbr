-- Lead.updatedAt (retenção LGPD mede o prazo a partir da última transição, não da criação).
-- Seguro para produção com dados: adiciona nula, preenche as linhas existentes com createdAt e só então
-- torna NOT NULL. O Prisma passa a manter a coluna (@updatedAt) em cada escrita.
ALTER TABLE "Lead" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "Lead" SET "updatedAt" = "createdAt" WHERE "updatedAt" IS NULL;
ALTER TABLE "Lead" ALTER COLUMN "updatedAt" SET NOT NULL;
