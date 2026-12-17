-- DESFAZER a parte de pagamento das ofertas por tamanho (migração 0448). Rodar só com ordem do Matthews.
-- Passo 1 (basta para tudo parar de valer; não apaga nada):
UPDATE public.events
   SET size_offer_pix_rule_enabled = false, size_offer_cancel_pix_enabled = false, size_offer_charge_check_enabled = false
 WHERE size_offer_pix_rule_enabled OR size_offer_cancel_pix_enabled OR size_offer_charge_check_enabled;

-- Passo 2 (opcional, como migração): devolver os gatilhos ao estado anterior. Histórico e colunas ficam.
-- DROP TRIGGER IF EXISTS trg_orders_size_offer_hold ON public.orders;
-- CREATE OR REPLACE TRIGGER trg_online_order_stock_movement AFTER INSERT OR UPDATE OF is_paid ON public.orders
--   FOR EACH ROW EXECUTE FUNCTION public.apply_online_order_stock_movement();
-- A função campanha_oferta_lote_esgotado anterior está em drizzle/migrations/0443_ofertas_por_tamanho_lote_ajustes.sql
-- (reaplicar o CREATE OR REPLACE de lá). Com a chave desligada a versão nova já se comporta igual.

-- Passo 3: código — reverter o commit desta entrega e reimplantar mercadopago-create-pix, pagarme-create-charge,
-- split-payment, live-selfservice, live-member-area, live-catalog, event-order-route-to-pos; apagar a função
-- campanha-oferta-cancelar-pix. Pedidos já marcados (orders.size_offer_hold) continuam visíveis em Pagamentos para conferir.

-- Revisão de 17/12/2026 (migração 0449): colunas next_attempt_at/expected_reference na fila, reserva com espera,
-- partes de pagamento dividido na fila e aviso na liberação. Com as chaves desligadas nada disso roda.
-- Para voltar ao estado de 16/12: reaplicar os CREATE OR REPLACE de campanha_oferta_pix_cancel_claim,
-- campanha_oferta_lote_esgotado e campanha_oferta_hold_liberar de drizzle/migrations/0448_ofertas_por_tamanho_pagamento.sql
-- (as colunas novas podem ficar). Código: reverter o commit da revisão e reimplantar split-payment,
-- livete-payment-confirmation, mercadopago-poll-pending, meta-capi-event, automation-trigger-pos-sale e
-- campanha-oferta-cancelar-pix.
