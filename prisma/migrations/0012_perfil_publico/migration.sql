-- Perfil público opcional do pedreiro. Aditiva: só colunas novas em "Professional", todas com padrão desligado/vazio.
-- Nenhum perfil fica público por esta migration: a página exige PERFIL_PUBLICO_ENABLED=true (runtime) e o opt-in do pedreiro.
-- Rollback: ALTER TABLE "Professional" DROP COLUMN "perfilPublicoOptIn", DROP COLUMN "perfilPublicoOptInEm",
--   DROP COLUMN "perfilWhatsappPublico", DROP COLUMN "perfilBio", DROP COLUMN "perfilServicos";
ALTER TABLE "Professional" ADD COLUMN     "perfilBio" TEXT,
ADD COLUMN     "perfilPublicoOptIn" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "perfilPublicoOptInEm" TIMESTAMP(3),
ADD COLUMN     "perfilServicos" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "perfilWhatsappPublico" BOOLEAN NOT NULL DEFAULT false;
