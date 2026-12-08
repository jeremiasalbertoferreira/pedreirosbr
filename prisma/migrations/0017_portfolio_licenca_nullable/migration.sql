-- Licença fica nula enquanto a foto aguarda o aceite (AGUARDANDO_ACEITE, imagem de WhatsApp sem legenda
-- à espera do SIM). Relaxar NOT NULL é seguro para produção (mantém os valores existentes).
ALTER TABLE "ProfilePhoto" ALTER COLUMN "licencaAceitaEm" DROP NOT NULL;
