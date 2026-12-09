-- CreateTable
CREATE TABLE "Celula" (
    "id" TEXT NOT NULL,
    "territorySlug" TEXT NOT NULL,
    "oficio" TEXT NOT NULL DEFAULT 'pedreiro',
    "estado" TEXT NOT NULL DEFAULT 'FECHADA',
    "desde" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "motivo" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Celula_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CelulaEvento" (
    "id" TEXT NOT NULL,
    "celulaId" TEXT NOT NULL,
    "de" TEXT,
    "para" TEXT NOT NULL,
    "motivo" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CelulaEvento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Celula_estado_idx" ON "Celula"("estado");

-- CreateIndex
CREATE UNIQUE INDEX "Celula_territorySlug_oficio_key" ON "Celula"("territorySlug", "oficio");

-- CreateIndex
CREATE INDEX "CelulaEvento_celulaId_criadoEm_idx" ON "CelulaEvento"("celulaId", "criadoEm");

-- AddForeignKey
ALTER TABLE "CelulaEvento" ADD CONSTRAINT "CelulaEvento_celulaId_fkey" FOREIGN KEY ("celulaId") REFERENCES "Celula"("id") ON DELETE CASCADE ON UPDATE CASCADE;
