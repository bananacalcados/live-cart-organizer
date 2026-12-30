\set ON_ERROR_STOP on
CREATE ROLE anon; CREATE ROLE authenticated;
CREATE TABLE public.pos_sellers (id uuid PRIMARY KEY, name text);
CREATE TABLE public.pos_sales (id serial PRIMARY KEY, seller_id uuid, total numeric);
INSERT INTO pos_sellers VALUES
 ('240cf936-9410-47be-99fd-46199f87a650','Emilly P'),('20bd6ccb-1af6-4aec-af74-98aa70515667','Emilly C'),
 ('d59c1f61-03b1-4c19-a022-52845420b968','Jessica P'),('9cf13547-2535-4b27-9c6a-bd320cf41622','Jessica C'),
 ('4cb7ca8f-3391-46fa-96a0-452ce45ab9a6','Vitoria P'),('f24cbd5d-21f2-4c27-8b4b-26402e5d4738','Vitoria C'),
 ('11111111-1111-1111-1111-111111111111','Nayra');
\i src/test/sellerSameAs.migration.sql
DO $$ DECLARE v uuid; BEGIN
  INSERT INTO pos_sales(seller_id,total) VALUES ('20bd6ccb-1af6-4aec-af74-98aa70515667',10) RETURNING seller_id INTO v;
  ASSERT v = '240cf936-9410-47be-99fd-46199f87a650', 'venda nova no Centro cai na ficha principal';
  INSERT INTO pos_sales(seller_id,total) VALUES ('11111111-1111-1111-1111-111111111111',10) RETURNING seller_id INTO v;
  ASSERT v = '11111111-1111-1111-1111-111111111111', 'vendedora sem ficha repetida não muda';
  INSERT INTO pos_sales(seller_id,total) VALUES (NULL,10) RETURNING seller_id INTO v;
  ASSERT v IS NULL, 'sem vendedora continua sem';
  UPDATE pos_sales SET seller_id = 'f24cbd5d-21f2-4c27-8b4b-26402e5d4738' WHERE id = 3 RETURNING seller_id INTO v;
  ASSERT v = '4cb7ca8f-3391-46fa-96a0-452ce45ab9a6', 'troca de vendedora também vai para a principal';
  UPDATE pos_sales SET seller_id = '9cf13547-2535-4b27-9c6a-bd320cf41622' WHERE id = 2 RETURNING seller_id INTO v;
  ASSERT v = 'd59c1f61-03b1-4c19-a022-52845420b968', 'Jessica';
  UPDATE pos_sales SET total = 20 WHERE id = 1;
  BEGIN UPDATE pos_sellers SET same_as_id = id WHERE name = 'Nayra'; ASSERT false, 'devia recusar'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
\echo OK
