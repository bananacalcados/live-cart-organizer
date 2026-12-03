ALTER TABLE public.shipment_simulations ADD COLUMN IF NOT EXISTS incidents jsonb NOT NULL DEFAULT '[]'::jsonb;
UPDATE public.shipment_simulations
SET incidents = jsonb_build_array(jsonb_build_object('id', gen_random_uuid()::text, 'type', incident_type, 'at', coalesce(incident_at, updated_at, created_at)))
WHERE incident_type IS NOT NULL AND incidents = '[]'::jsonb;
COMMENT ON COLUMN public.shipment_simulations.incidents IS 'Avisos manuais do acompanhamento [{id,type,at}]; incident_type/incident_at espelham o mais recente.';