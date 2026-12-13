-- CreateTable
CREATE TABLE "CandidatoCaptacao" (
    "id" TEXT NOT NULL,
    "placeId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "nota" DOUBLE PRECISION,
    "avaliacoes" INTEGER NOT NULL DEFAULT 0,
    "endereco" TEXT,
    "mapsUri" TEXT,
    "cidade" TEXT NOT NULL,
    "uf" TEXT NOT NULL,
    "territorySlug" TEXT NOT NULL,
    "servico" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'sugerido',
    "leadId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidatoCaptacao_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaptacaoBuscaCache" (
    "id" TEXT NOT NULL,
    "territorySlug" TEXT NOT NULL,
    "cidade" TEXT NOT NULL,
    "uf" TEXT NOT NULL,
    "servico" TEXT NOT NULL,
    "resultados" JSONB NOT NULL,
    "buscadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CaptacaoBuscaCache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CandidatoCaptacao_codigo_key" ON "CandidatoCaptacao"("codigo");

-- CreateIndex
CREATE INDEX "CandidatoCaptacao_territorySlug_servico_status_idx" ON "CandidatoCaptacao"("territorySlug", "servico", "status");

-- CreateIndex
CREATE INDEX "CandidatoCaptacao_leadId_createdAt_idx" ON "CandidatoCaptacao"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "CandidatoCaptacao_telefone_idx" ON "CandidatoCaptacao"("telefone");

-- CreateIndex
CREATE UNIQUE INDEX "CandidatoCaptacao_placeId_territorySlug_servico_key" ON "CandidatoCaptacao"("placeId", "territorySlug", "servico");

-- CreateIndex
CREATE INDEX "CaptacaoBuscaCache_buscadoEm_idx" ON "CaptacaoBuscaCache"("buscadoEm");

-- CreateIndex
CREATE UNIQUE INDEX "CaptacaoBuscaCache_territorySlug_servico_key" ON "CaptacaoBuscaCache"("territorySlug", "servico");

-- AddForeignKey
ALTER TABLE "CandidatoCaptacao" ADD CONSTRAINT "CandidatoCaptacao_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
