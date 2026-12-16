-- DESFAZER as mudanças de 16/12/2026 nas ofertas por tamanho. Rodar bloco a bloco.

-- A) Fotografia diária: parar a rotina e remover (as fotos são só cópia de leitura; nada da operação depende delas).
SELECT cron.unschedule('campanha-oferta-snapshot-diaria');
DROP FUNCTION IF EXISTS public.campanha_oferta_snapshot_resumo();
DROP FUNCTION IF EXISTS public.campanha_oferta_snapshot_latest(uuid, text, integer, integer);
DROP FUNCTION IF EXISTS public.campanha_oferta_snapshot_run(boolean);
-- DROP TABLE IF EXISTS public.campanha_oferta_snapshot;   -- só depois de remover as funções acima

-- B) Regra da movimentação interna: voltar a função de leitura à definição anterior.
-- A definição anterior está guardada; como o retorno ganhou uma coluna, é preciso remover antes de recriar.
-- (Com a foto diária ativa, fazer o bloco A primeiro: a rotina grava a coluna nova.)
DROP FUNCTION IF EXISTS public.campanha_oferta_tamanho(timestamptz, uuid);
DO $u$
DECLARE v text;
BEGIN
  FOR v IN SELECT def FROM public._backup_function_defs
           WHERE name IN ('campanha_oferta_tamanho@2026-12-16-oferta-tamanho', 'campanha_lote_parado@2026-12-16-oferta-tamanho')
           ORDER BY name DESC LOOP
    EXECUTE v;
  END LOOP;
END $u$;
REVOKE ALL ON FUNCTION public.campanha_oferta_tamanho(timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.campanha_oferta_tamanho(timestamptz, uuid) TO authenticated, service_role;
