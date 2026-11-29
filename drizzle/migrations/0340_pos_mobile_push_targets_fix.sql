CREATE TABLE IF NOT EXISTS public.pos_push_skip_stats(
 day date NOT NULL, reason text NOT NULL, n integer NOT NULL DEFAULT 0,
 last_message_id uuid, last_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(day,reason));
REVOKE ALL ON public.pos_push_skip_stats FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.pos_push_skip_stats TO authenticated;
GRANT ALL ON public.pos_push_skip_stats TO service_role;
ALTER TABLE public.pos_push_skip_stats ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pos_push_skip_stats_admin_read ON public.pos_push_skip_stats;
CREATE POLICY pos_push_skip_stats_admin_read ON public.pos_push_skip_stats FOR SELECT TO authenticated USING (public.has_role(auth.uid(),'admin'));
