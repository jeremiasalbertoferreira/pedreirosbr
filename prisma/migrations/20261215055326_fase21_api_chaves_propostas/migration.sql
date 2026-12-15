-- CreateTable
CREATE TABLE "AnuncioChaveApi" (
    "id" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "prefixo" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "escopos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tetoGastoDiarioCentavos" INTEGER NOT NULL DEFAULT 0,
    "ultimoUsoEm" TIMESTAMP(3),
    "revogadaEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnuncioChaveApi_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioProposta" (
    "id" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "chaveId" TEXT,
    "acao" JSONB NOT NULL,
    "resumo" TEXT NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'PENDENTE',
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "resolvidaEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnuncioProposta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioApiIdempotencia" (
    "id" TEXT NOT NULL,
    "chaveId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "statusHttp" INTEGER NOT NULL,
    "respostaJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnuncioApiIdempotencia_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioChaveApi_prefixo_key" ON "AnuncioChaveApi"("prefixo");

-- CreateIndex
CREATE INDEX "AnuncioChaveApi_anuncianteId_idx" ON "AnuncioChaveApi"("anuncianteId");

-- CreateIndex
CREATE INDEX "AnuncioProposta_anuncianteId_estado_idx" ON "AnuncioProposta"("anuncianteId", "estado");

-- CreateIndex
CREATE INDEX "AnuncioApiIdempotencia_createdAt_idx" ON "AnuncioApiIdempotencia"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioApiIdempotencia_chaveId_idempotencyKey_key" ON "AnuncioApiIdempotencia"("chaveId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "AnuncioChaveApi" ADD CONSTRAINT "AnuncioChaveApi_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioProposta" ADD CONSTRAINT "AnuncioProposta_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioProposta" ADD CONSTRAINT "AnuncioProposta_chaveId_fkey" FOREIGN KEY ("chaveId") REFERENCES "AnuncioChaveApi"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioApiIdempotencia" ADD CONSTRAINT "AnuncioApiIdempotencia_chaveId_fkey" FOREIGN KEY ("chaveId") REFERENCES "AnuncioChaveApi"("id") ON DELETE CASCADE ON UPDATE CASCADE;
