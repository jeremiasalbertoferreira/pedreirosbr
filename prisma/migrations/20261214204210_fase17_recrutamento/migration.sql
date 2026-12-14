-- CreateTable
CREATE TABLE "RecrutamentoContato" (
    "telefoneHash" TEXT NOT NULL,
    "placeId" TEXT,
    "contatadoEm" TIMESTAMP(3),
    "optOut" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecrutamentoContato_pkey" PRIMARY KEY ("telefoneHash")
);

-- CreateIndex
CREATE INDEX "RecrutamentoContato_placeId_idx" ON "RecrutamentoContato"("placeId");

-- CreateIndex
CREATE INDEX "RecrutamentoContato_contatadoEm_idx" ON "RecrutamentoContato"("contatadoEm");
