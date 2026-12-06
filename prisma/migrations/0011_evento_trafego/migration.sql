-- Medição de origem do tráfego e de cliques em afiliado/anúncio. Aditiva (tabela nova, sem tocar nas existentes).
-- Sem IP, sem cookie e sem identificador do visitante; só grava depois do aceite e com MEDICAO_ORIGEM_ENABLED=true.
-- Rollback: DROP TABLE "EventoTrafego";
CREATE TABLE "EventoTrafego" (
    "id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "pagina" TEXT NOT NULL,
    "origem" TEXT,
    "meio" TEXT,
    "campanha" TEXT,
    "referrerHost" TEXT,
    "parceiro" TEXT,
    "item" TEXT,
    "calculadora" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventoTrafego_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EventoTrafego_tipo_createdAt_idx" ON "EventoTrafego"("tipo", "createdAt");
CREATE INDEX "EventoTrafego_origem_createdAt_idx" ON "EventoTrafego"("origem", "createdAt");
