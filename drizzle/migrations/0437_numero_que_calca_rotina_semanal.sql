-- Rotina semanal do "número que calça" (ok do Matthews em 16/12/2026). Só acrescenta.
-- Chama a regra já pronta (shoe_size_fill_from_purchases): só ficha SEM número, origem 'inferido'.
-- Lotes de 200 com COMMIT e pausa entre eles; pula se houver disparo saindo; para se um disparo começar no meio.
CREATE OR REPLACE PROCEDURE public.shoe_size_fill_weekly_run()
LANGUAGE plpgsql
AS $p$
DECLARE
  v_label text := 'rotina_' || to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD');
  v_n integer;
  v_total integer := 0;
  v_i integer := 0;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF NOT pg_try_advisory_lock(hashtext('shoe_size_fill_weekly_run')) THEN
    RAISE NOTICE 'shoe_size_fill_weekly_run: ja em execucao';
    RETURN;
  END IF;
  BEGIN
    LOOP
      IF EXISTS (SELECT 1 FROM public.dispatch_history d WHERE d.status IN ('sending', 'processing'))
         OR EXISTS (SELECT 1 FROM public.event_bulk_sends b WHERE b.status IN ('queued', 'processing'))
         OR EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.pid <> pg_backend_pid() AND a.state = 'active'
                     AND a.query ILIKE '%recalculate_lead_temperature%' AND a.query NOT ILIKE '%pg_stat_activity%') THEN
        RAISE NOTICE 'shoe_size_fill_weekly_run: pulou (disparo ou recalculo em andamento) apos % fichas', v_total;
        EXIT;
      END IF;
      v_n := public.shoe_size_fill_from_purchases(200, v_label);
      v_total := v_total + COALESCE(v_n, 0);
      v_i := v_i + 1;
      COMMIT;
      EXIT WHEN COALESCE(v_n, 0) < 200 OR v_i >= 15;
      PERFORM pg_sleep(1);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_advisory_unlock(hashtext('shoe_size_fill_weekly_run'));
    RAISE;
  END;
  PERFORM pg_advisory_unlock(hashtext('shoe_size_fill_weekly_run'));
  RAISE NOTICE 'shoe_size_fill_weekly_run: % fichas preenchidas (%)', v_total, v_label;
END;
$p$;
REVOKE ALL ON PROCEDURE public.shoe_size_fill_weekly_run() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON PROCEDURE public.shoe_size_fill_weekly_run() TO service_role;