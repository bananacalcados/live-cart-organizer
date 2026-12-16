-- DESFAZER o campo "número que calça" (16/12/2026).
-- 1) Desligar a pergunta em todos os eventos (volta ao cadastro de hoje na hora):
UPDATE public.events SET self_service_ask_shoe_size = false WHERE self_service_ask_shoe_size;
-- 2) Opcional, só se quiser tirar tudo (reverter antes o commit e publicar de novo a função live-selfservice):
-- DROP FUNCTION IF EXISTS public.selfservice_save_shoe_size(text, text, integer);
-- As colunas events.self_service_ask_shoe_size, customers_unified.shoe_size_source e shoe_size_updated_at
-- podem ficar: desligadas/vazias não fazem nada. O número em si (shoe_size) já existia e não deve ser apagado.
