INSERT INTO public.pos_store_business_hours(store_id,weekday,opens_at,closes_at)
SELECT s.id, d.wd, '09:00'::time, CASE WHEN d.wd=6 THEN '12:00'::time ELSE '18:00'::time END
FROM public.pos_stores s CROSS JOIN (VALUES (1),(2),(3),(4),(5),(6)) d(wd)
WHERE s.id IN ('1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','4ade7b44-5043-4ab1-a124-7a6ab5468e29','2bd2c08d-321c-47ee-98a9-e27e936818ab')
ON CONFLICT (store_id,weekday) DO NOTHING;