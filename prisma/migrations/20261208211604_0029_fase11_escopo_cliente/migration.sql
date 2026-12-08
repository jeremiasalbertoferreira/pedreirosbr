-- CreateTable
CREATE TABLE "LeadScope" (
    "leadId" TEXT NOT NULL,
    "estado" TEXT NOT NULL,
    "servicoTexto" TEXT,
    "medidas" TEXT,
    "bairro" TEXT,
    "prazo" TEXT,
    "perguntaEnviadaEm" TIMESTAMP(3),
    "iniciadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "concluidoEm" TIMESTAMP(3),
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadScope_pkey" PRIMARY KEY ("leadId")
);

-- CreateTable
CREATE TABLE "LeadFoto" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "mensagemId" TEXT,
    "bytes" BYTEA NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'image/webp',
    "largura" INTEGER NOT NULL,
    "altura" INTEGER NOT NULL,
    "tamanhoBytes" INTEGER NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "apagadaEm" TIMESTAMP(3),

    CONSTRAINT "LeadFoto_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeadScope_estado_atualizadoEm_idx" ON "LeadScope"("estado", "atualizadoEm");

-- CreateIndex
CREATE UNIQUE INDEX "LeadFoto_codigo_key" ON "LeadFoto"("codigo");

-- CreateIndex
CREATE UNIQUE INDEX "LeadFoto_mensagemId_key" ON "LeadFoto"("mensagemId");

-- CreateIndex
CREATE INDEX "LeadFoto_leadId_criadaEm_idx" ON "LeadFoto"("leadId", "criadaEm");

-- AddForeignKey
ALTER TABLE "LeadScope" ADD CONSTRAINT "LeadScope_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadFoto" ADD CONSTRAINT "LeadFoto_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
