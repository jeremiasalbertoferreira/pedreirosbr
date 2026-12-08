-- Preserva a entrega contratada no modelo novo. Assinaturas vigentes (status 'assinante' ou
-- 'inadimplente'), criadas antes de recebePedidos existir, ficam com recebePedidos=true para
-- continuarem recebendo os contatos que já pagam. Passam a poder pausar com PARAR PEDIDOS.
-- Backfill não destrutivo: só liga a preferência de quem já é assinante/inadimplente.
UPDATE "Professional"
SET "recebePedidos" = true,
    "recebePedidosEm" = COALESCE("recebePedidosEm", now())
WHERE "status" IN ('assinante', 'inadimplente')
  AND "recebePedidos" = false;
