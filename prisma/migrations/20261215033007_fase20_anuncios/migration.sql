-- AlterTable
ALTER TABLE "NotaFiscal" ADD COLUMN     "anuncianteId" TEXT,
ALTER COLUMN "professionalId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "Anunciante" (
    "id" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "cnpj" TEXT NOT NULL,
    "razaoSocial" TEXT NOT NULL,
    "nomeExibicao" TEXT NOT NULL,
    "site" TEXT,
    "emailContato" TEXT NOT NULL,
    "whatsappResponsavel" TEXT NOT NULL,
    "categoria" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE_VERIFICACAO',
    "verificadoEm" TIMESTAMP(3),
    "termosVersao" TEXT NOT NULL,
    "termosAceitosEm" TIMESTAMP(3) NOT NULL,
    "customerIdAsaas" TEXT,
    "saldoCentavos" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Anunciante_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncianteSessao" (
    "tokenHash" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "csrfToken" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnuncianteSessao_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateTable
CREATE TABLE "AnuncioCriativo" (
    "id" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "texto" TEXT NOT NULL,
    "chamada" TEXT NOT NULL,
    "destinoTipo" TEXT NOT NULL,
    "destinoUrl" TEXT NOT NULL,
    "logo" BYTEA,
    "logoTamanho" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'EM_ANALISE',
    "motivo" TEXT,
    "checagens" JSONB,
    "moderadoEm" TIMESTAMP(3),
    "moderadoPor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnuncioCriativo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioCampanha" (
    "id" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "criativoId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RASCUNHO',
    "posicoes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "geoTipo" TEXT NOT NULL DEFAULT 'BRASIL',
    "uf" TEXT,
    "cidadeSlug" TEXT,
    "raioKm" INTEGER,
    "servicos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "portes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lanceCentavos" INTEGER,
    "orcamentoDiarioCentavos" INTEGER,
    "precoMensalCentavos" INTEGER,
    "periodoInicio" TIMESTAMP(3),
    "periodoFim" TIMESTAMP(3),
    "renovacaoAutomatica" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnuncioCampanha_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioRecarga" (
    "id" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "valorCentavos" INTEGER NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'CRIANDO',
    "paymentId" TEXT,
    "customerId" TEXT,
    "environment" TEXT,
    "invoiceUrl" TEXT,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pagaEm" TIMESTAMP(3),

    CONSTRAINT "AnuncioRecarga_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioLancamento" (
    "id" TEXT NOT NULL,
    "anuncianteId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "valorCentavos" INTEGER NOT NULL,
    "referencia" TEXT,
    "saldoApos" INTEGER NOT NULL,
    "motivo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnuncioLancamento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioEvento" (
    "id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "campanhaId" TEXT NOT NULL,
    "posicao" TEXT NOT NULL,
    "cidadeSlug" TEXT,
    "servico" TEXT,
    "custoCentavos" INTEGER NOT NULL DEFAULT 0,
    "cobrado" BOOLEAN NOT NULL DEFAULT false,
    "visitanteHash" TEXT,
    "tokenRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnuncioEvento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnuncioMetricaDia" (
    "id" TEXT NOT NULL,
    "dia" TEXT NOT NULL,
    "campanhaId" TEXT NOT NULL,
    "posicao" TEXT NOT NULL,
    "cidadeSlug" TEXT NOT NULL DEFAULT '',
    "impressoes" INTEGER NOT NULL DEFAULT 0,
    "cliques" INTEGER NOT NULL DEFAULT 0,
    "contatos" INTEGER NOT NULL DEFAULT 0,
    "gastoCentavos" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AnuncioMetricaDia_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Anunciante_codigo_key" ON "Anunciante"("codigo");

-- CreateIndex
CREATE UNIQUE INDEX "Anunciante_cnpj_key" ON "Anunciante"("cnpj");

-- CreateIndex
CREATE INDEX "Anunciante_status_idx" ON "Anunciante"("status");

-- CreateIndex
CREATE INDEX "AnuncianteSessao_anuncianteId_idx" ON "AnuncianteSessao"("anuncianteId");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioCriativo_codigo_key" ON "AnuncioCriativo"("codigo");

-- CreateIndex
CREATE INDEX "AnuncioCriativo_anuncianteId_status_idx" ON "AnuncioCriativo"("anuncianteId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioCampanha_codigo_key" ON "AnuncioCampanha"("codigo");

-- CreateIndex
CREATE INDEX "AnuncioCampanha_tipo_status_idx" ON "AnuncioCampanha"("tipo", "status");

-- CreateIndex
CREATE INDEX "AnuncioCampanha_anuncianteId_status_idx" ON "AnuncioCampanha"("anuncianteId", "status");

-- CreateIndex
CREATE INDEX "AnuncioCampanha_status_cidadeSlug_idx" ON "AnuncioCampanha"("status", "cidadeSlug");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioRecarga_paymentId_key" ON "AnuncioRecarga"("paymentId");

-- CreateIndex
CREATE INDEX "AnuncioRecarga_anuncianteId_criadaEm_idx" ON "AnuncioRecarga"("anuncianteId", "criadaEm");

-- CreateIndex
CREATE INDEX "AnuncioRecarga_estado_criadaEm_idx" ON "AnuncioRecarga"("estado", "criadaEm");

-- CreateIndex
CREATE INDEX "AnuncioLancamento_anuncianteId_createdAt_idx" ON "AnuncioLancamento"("anuncianteId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioLancamento_tipo_referencia_key" ON "AnuncioLancamento"("tipo", "referencia");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioEvento_tokenRef_key" ON "AnuncioEvento"("tokenRef");

-- CreateIndex
CREATE INDEX "AnuncioEvento_campanhaId_tipo_createdAt_idx" ON "AnuncioEvento"("campanhaId", "tipo", "createdAt");

-- CreateIndex
CREATE INDEX "AnuncioEvento_createdAt_idx" ON "AnuncioEvento"("createdAt");

-- CreateIndex
CREATE INDEX "AnuncioEvento_visitanteHash_campanhaId_createdAt_idx" ON "AnuncioEvento"("visitanteHash", "campanhaId", "createdAt");

-- CreateIndex
CREATE INDEX "AnuncioMetricaDia_campanhaId_dia_idx" ON "AnuncioMetricaDia"("campanhaId", "dia");

-- CreateIndex
CREATE INDEX "AnuncioMetricaDia_dia_idx" ON "AnuncioMetricaDia"("dia");

-- CreateIndex
CREATE UNIQUE INDEX "AnuncioMetricaDia_dia_campanhaId_posicao_cidadeSlug_key" ON "AnuncioMetricaDia"("dia", "campanhaId", "posicao", "cidadeSlug");

-- AddForeignKey
ALTER TABLE "AnuncianteSessao" ADD CONSTRAINT "AnuncianteSessao_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioCriativo" ADD CONSTRAINT "AnuncioCriativo_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioCampanha" ADD CONSTRAINT "AnuncioCampanha_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioCampanha" ADD CONSTRAINT "AnuncioCampanha_criativoId_fkey" FOREIGN KEY ("criativoId") REFERENCES "AnuncioCriativo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioRecarga" ADD CONSTRAINT "AnuncioRecarga_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioLancamento" ADD CONSTRAINT "AnuncioLancamento_anuncianteId_fkey" FOREIGN KEY ("anuncianteId") REFERENCES "Anunciante"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioEvento" ADD CONSTRAINT "AnuncioEvento_campanhaId_fkey" FOREIGN KEY ("campanhaId") REFERENCES "AnuncioCampanha"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnuncioMetricaDia" ADD CONSTRAINT "AnuncioMetricaDia_campanhaId_fkey" FOREIGN KEY ("campanhaId") REFERENCES "AnuncioCampanha"("id") ON DELETE CASCADE ON UPDATE CASCADE;
