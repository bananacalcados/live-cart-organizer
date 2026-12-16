REVOKE ALL ON public.campanha_oferta_vitrine_ajustes, public.campanha_oferta_pedido_itens, public.campanha_oferta_publico FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.campanha_oferta_vitrine_ajustes TO authenticated;
GRANT SELECT ON public.campanha_oferta_pedido_itens TO authenticated;
GRANT SELECT ON public.campanha_oferta_publico TO authenticated;
GRANT ALL ON public.campanha_oferta_vitrine_ajustes, public.campanha_oferta_pedido_itens, public.campanha_oferta_publico TO service_role;