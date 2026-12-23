-- Helpers somente leitura; a bipagem continua INVOKER e respeita RLS dos pedidos.
GRANT EXECUTE ON FUNCTION public._exp_norm(text), public._exp_scan_keys(text) TO authenticated;
