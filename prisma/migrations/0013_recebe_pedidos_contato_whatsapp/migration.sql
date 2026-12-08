-- AlterTable
ALTER TABLE "Professional" ADD COLUMN     "recebePedidos" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recebePedidosEm" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ContatoWhatsapp" (
    "whatsapp" TEXT NOT NULL,
    "ultimaEntradaEm" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContatoWhatsapp_pkey" PRIMARY KEY ("whatsapp")
);
