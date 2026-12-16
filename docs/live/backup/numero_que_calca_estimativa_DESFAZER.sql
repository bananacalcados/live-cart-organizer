-- DESFAZER a carga da estimativa do "número que calça" (16/12/2026).
-- Limpa SOMENTE o que a carga gravou e que ninguém alterou depois: a ficha ainda tem o mesmo número e a origem "inferido".
-- Ficha em que a cliente ou a equipe informou outro número depois NÃO é tocada.
-- Rodar em lotes (repetir até devolver 0 linhas); trocar o rótulo se for desfazer outra carga.
WITH alvo AS (
  SELECT c.id
  FROM public._backup_shoe_size_estimate_fill b
  JOIN public.customers_unified c ON c.id = b.customer_id
  WHERE b.run_label = 'carga_2026-12-16'
    AND c.shoe_size_source = 'inferido' AND c.shoe_size = b.shoe_size
  ORDER BY c.id
  LIMIT 500
)
UPDATE public.customers_unified c
   SET shoe_size = NULL, shoe_size_source = NULL, shoe_size_updated_at = NULL
  FROM alvo
 WHERE c.id = alvo.id;

-- Conferência depois de desfazer (tem de dar 0):
-- SELECT count(*) FROM public._backup_shoe_size_estimate_fill b JOIN public.customers_unified c ON c.id = b.customer_id
--  WHERE b.run_label = 'carga_2026-12-16' AND c.shoe_size_source = 'inferido' AND c.shoe_size = b.shoe_size;

-- Opcional, só se quiser tirar a regra também (a lista de backup pode ficar):
-- DROP FUNCTION IF EXISTS public.shoe_size_fill_from_purchases(integer, text, uuid[]);
-- DROP FUNCTION IF EXISTS public.shoe_size_estimate_from_purchases(integer);

-- ===== ROTINA SEMANAL (agendada em 16/12/2026) =====
-- 1) Desagendar (para de rodar aos domingos 03:55 de Brasília):
-- SELECT cron.unschedule('shoe-size-estimate-weekly');
-- 2) Só pausar, sem apagar o agendamento (pegar o id em supabase--list_http_schedules):
-- SELECT cron.alter_job(<id>, active := false);
-- 3) Limpar o que UMA execução gravou: usar o bloco do início deste arquivo trocando o rótulo
--    'carga_2026-12-16' por 'rotina_AAAA-MM-DD' (rótulos: SELECT run_label, count(*) FROM _backup_shoe_size_estimate_fill GROUP BY 1).
-- 4) Opcional, tirar a rotina: DROP PROCEDURE IF EXISTS public.shoe_size_fill_weekly_run();
