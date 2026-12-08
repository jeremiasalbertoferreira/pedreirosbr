-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "diasAtendimento" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "disponibilidadeAtualizadaEm" TIMESTAMP(3),
ADD COLUMN     "disponivelAPartirDe" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ProfilePhoto" (
    "id" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "bytes" BYTEA NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'image/webp',
    "largura" INTEGER NOT NULL,
    "altura" INTEGER NOT NULL,
    "tamanhoBytes" INTEGER NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "origem" TEXT NOT NULL,
    "licencaAceitaEm" TIMESTAMP(3) NOT NULL,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "moderadaEm" TIMESTAMP(3),
    "moderadaPor" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfilePhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoModerationLog" (
    "id" TEXT NOT NULL,
    "photoCodigo" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "acao" TEXT NOT NULL,
    "ator" TEXT NOT NULL,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoModerationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PerfilEditSession" (
    "tokenHash" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "csrfToken" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PerfilEditSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProfilePhoto_codigo_key" ON "ProfilePhoto"("codigo");

-- CreateIndex
CREATE INDEX "ProfilePhoto_professionalId_status_idx" ON "ProfilePhoto"("professionalId", "status");

-- CreateIndex
CREATE INDEX "PhotoModerationLog_photoCodigo_criadoEm_idx" ON "PhotoModerationLog"("photoCodigo", "criadoEm");

-- CreateIndex
CREATE INDEX "PerfilEditSession_professionalId_idx" ON "PerfilEditSession"("professionalId");

-- AddForeignKey
ALTER TABLE "ProfilePhoto" ADD CONSTRAINT "ProfilePhoto_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "Professional"("id") ON DELETE CASCADE ON UPDATE CASCADE;
