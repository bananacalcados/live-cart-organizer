SET LOCAL lock_timeout = '3s';
-- Decisão do dono (23/12/2026): cadastro vitalício é o padrão de toda live nova. Só o DEFAULT; linhas existentes não mudam.
ALTER TABLE public.events ALTER COLUMN self_service_lifetime_registration_enabled SET DEFAULT true;