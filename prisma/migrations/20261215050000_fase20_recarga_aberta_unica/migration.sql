-- Idempotência da recarga: no máximo UMA recarga "aberta" por anunciante (anti-duplo-envio e anti-dois-Pix).
-- Estados abertos: CRIANDO (antes do POST), EMITINDO (POST em curso), EMITIDA (Pix emitido, aguardando
-- pagamento) e REVISAO (emissão ambígua, aguarda conciliação). PAGA/FALHOU/(CANCELADA) liberam nova recarga.
-- Índice parcial único (não representável no schema Prisma; criado aqui).
CREATE UNIQUE INDEX "AnuncioRecarga_aberta_unica"
  ON "AnuncioRecarga" ("anuncianteId")
  WHERE "estado" IN ('CRIANDO', 'EMITINDO', 'EMITIDA', 'REVISAO');
