SET LOCAL lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS idx_customers_unified_opt_out ON public.customers_unified (id) WHERE opt_out_mass_dispatch;