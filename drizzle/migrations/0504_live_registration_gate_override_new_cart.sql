SET LOCAL lock_timeout = '3s';
-- "Liberar mesmo assim" em carrinho NOVO: a trava marca a liberação como usada apontando para o
-- pedido antes de ele existir (gatilho BEFORE INSERT), e a conferência imediata do vínculo recusava
-- a gravação inteira. A conferência passa para o fim da transação, quando o pedido já existe.
-- Só muda o momento da conferência: nenhuma linha é lida ou regravada.
ALTER TABLE public.live_registration_gate_overrides
  ALTER CONSTRAINT live_registration_gate_overrides_consumed_order_id_fkey DEFERRABLE INITIALLY DEFERRED;