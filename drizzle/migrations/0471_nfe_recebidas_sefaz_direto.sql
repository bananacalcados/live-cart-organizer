SET LOCAL lock_timeout = '800ms';

ALTER TABLE public.nfe_distribuicao_state
  ADD COLUMN IF NOT EXISTS next_allowed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_cstat text,
  ADD COLUMN IF NOT EXISTS last_motivo text,
  ADD COLUMN IF NOT EXISTS chave_window_start timestamptz,
  ADD COLUMN IF NOT EXISTS chave_window_count integer NOT NULL DEFAULT 0;

ALTER TABLE public.nfe_received
  ADD COLUMN IF NOT EXISTS situacao_nfe text NOT NULL DEFAULT 'autorizada',
  ADD COLUMN IF NOT EXISTS cancelada_em timestamptz,
  ADD COLUMN IF NOT EXISTS xml_path text,
  ADD COLUMN IF NOT EXISTS xml_baixado_em timestamptz,
  ADD COLUMN IF NOT EXISTS papel text NOT NULL DEFAULT 'destinatario',
  ADD COLUMN IF NOT EXISTS emitente_ie text;

ALTER TABLE public.nfe_received_events
  ADD COLUMN IF NOT EXISTS nsu text,
  ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'sistema',
  ADD COLUMN IF NOT EXISTS evento_codigo text,
  ADD COLUMN IF NOT EXISTS evento_data timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS nfe_received_events_nsu_uniq
  ON public.nfe_received_events (nfe_received_id, nsu) WHERE nsu IS NOT NULL;

COMMENT ON COLUMN public.nfe_received.xml_completo_content IS 'DEPRECATED: XML completo fica no bucket fiscal-documents (xml_path)';
COMMENT ON COLUMN public.nfe_distribuicao_state.next_allowed_at IS 'SEFAZ: sem documentos novos, nova consulta só após 1 hora (cStat 656 = consumo indevido)';