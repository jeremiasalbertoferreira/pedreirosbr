-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "nominalFallback" TEXT,
ADD COLUMN     "preferredProfessionalId" TEXT;

-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "perfilOficios" TEXT[] DEFAULT ARRAY[]::TEXT[];
