-- COMMIT por lote não pode ficar dentro de bloco com EXCEPTION; a trava de sessão cai sozinha quando a sessão do agendador termina.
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
  PERFORM pg_advisory_unlock(hashtext('shoe_size_fill_weekly_run'));
  RAISE NOTICE 'shoe_size_fill_weekly_run: % fichas preenchidas (%)', v_total, v_label;
END;
$p$;
REVOKE ALL ON PROCEDURE public.shoe_size_fill_weekly_run() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON PROCEDURE public.shoe_size_fill_weekly_run() TO service_role;