-- AlterTable
ALTER TABLE "CandidatoCaptacao" ADD COLUMN     "conviteEntregueEm" TIMESTAMP(3),
ADD COLUMN     "conviteEnviadoEm" TIMESTAMP(3),
ADD COLUMN     "conviteLidoEm" TIMESTAMP(3),
ADD COLUMN     "conviteMessageId" TEXT,
ADD COLUMN     "conviteStatus" TEXT,
ADD COLUMN     "linkEntregueEm" TIMESTAMP(3),
ADD COLUMN     "linkEnviadoEm" TIMESTAMP(3),
ADD COLUMN     "linkLidoEm" TIMESTAMP(3),
ADD COLUMN     "linkMessageId" TEXT,
ADD COLUMN     "linkStatus" TEXT;

-- AlterTable
ALTER TABLE "RecrutamentoContato" ADD COLUMN     "ultimaRespostaEm" TIMESTAMP(3);
