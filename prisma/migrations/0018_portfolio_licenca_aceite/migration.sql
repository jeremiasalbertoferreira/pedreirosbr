-- Registro do aceite de licença por foto: versão da declaração e como foi dado (legenda|sim|web).
-- Aditivo e seguro para produção com dados: só colunas novas nulas.
ALTER TABLE "ProfilePhoto" ADD COLUMN     "licencaVersao" TEXT,
ADD COLUMN     "licencaOrigem" TEXT;
