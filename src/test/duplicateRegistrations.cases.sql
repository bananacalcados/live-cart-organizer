CREATE TRIGGER trg_a_site_live_redirect_stock BEFORE INSERT OR UPDATE OF stock ON pos_products FOR EACH ROW EXECUTE FUNCTION site_live_redirect_stock();
CREATE TRIGGER trg_log_pos_products_stock_change AFTER UPDATE OF stock ON pos_products FOR EACH ROW EXECUTE FUNCTION log_pos_products_stock_change();
INSERT INTO pos_stores(id) VALUES('1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'),('4ade7b44-5043-4ab1-a124-7a6ab5468e29'),('2bd2c08d-321c-47ee-98a9-e27e936818ab');
INSERT INTO product_variants(sku,gtin,color,size,shopify_variant_id) VALUES('B38','7909027150732','Preto','38','1');
-- Centro: órfã A (0) e gêmea B (5); órfã sem gêmea C (4)
INSERT INTO pos_products(id,store_id,sku,barcode,parent_sku,color,size,stock) VALUES
 ('00000000-0000-0000-0000-0000000000a1','4ade7b44-5043-4ab1-a124-7a6ab5468e29','100313-PRETO-38','7890397987724','100313','PRETO','38',0),
 ('00000000-0000-0000-0000-0000000000b1','4ade7b44-5043-4ab1-a124-7a6ab5468e29','B38','7909027150732','100313','Preto','38',5),
 ('00000000-0000-0000-0000-0000000000c1','4ade7b44-5043-4ab1-a124-7a6ab5468e29','SOLO','555','999','Azul','40',4),
 ('00000000-0000-0000-0000-0000000000a2','1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','B38','7909027150732','100313','Preto','38',2),
 ('00000000-0000-0000-0000-0000000000a3','2bd2c08d-321c-47ee-98a9-e27e936818ab','B38','7909027150732','100313','Preto','38',0);
CREATE FUNCTION s(uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT stock FROM pos_products WHERE id=$1 $$;
-- venda antiga (item gravado antes, com código da órfã)
INSERT INTO pos_sales VALUES('00000000-0000-0000-0000-0000000000e1','completed','4ade7b44-5043-4ab1-a124-7a6ab5468e29',null,null,null);
ALTER TABLE pos_sale_items DISABLE TRIGGER a_pos_sale_item_orphan_to_twin;
INSERT INTO pos_sale_items(sale_id,sku,barcode,quantity) VALUES('00000000-0000-0000-0000-0000000000e1','100313-PRETO-38','7890397987724',1);
ALTER TABLE pos_sale_items ENABLE TRIGGER a_pos_sale_item_orphan_to_twin;
-- força baixa na órfã: simula função de venda escolhendo a órfã
BEGIN;
INSERT INTO pos_stock_adjustments(store_id,product_id,sku,barcode,direction,quantity,reason,movement_type,sale_id,sale_event) VALUES('4ade7b44-5043-4ab1-a124-7a6ab5468e29','00000000-0000-0000-0000-0000000000a1','100313-PRETO-38','7890397987724','out',1,'pos_sale','venda','00000000-0000-0000-0000-0000000000e1','sale');
UPDATE pos_products SET stock=stock-1 WHERE id='00000000-0000-0000-0000-0000000000a1';
COMMIT;
SELECT json_build_object('t','venda','orf',s('00000000-0000-0000-0000-0000000000a1'),'gem',s('00000000-0000-0000-0000-0000000000b1'),
 'adj',(SELECT count(*) FROM pos_stock_adjustments WHERE product_id='00000000-0000-0000-0000-0000000000b1' AND sale_id='00000000-0000-0000-0000-0000000000e1' AND reason LIKE 'Movimento de cadastro duplicado%'),
 'blind',(SELECT count(*) FROM pos_stock_adjustments WHERE reason LIKE 'Ajuste direto%'));
SELECT process_pos_sale_sale_event('00000000-0000-0000-0000-0000000000e1');
SELECT json_build_object('t','reprocessa','orf',s('00000000-0000-0000-0000-0000000000a1'),'gem',s('00000000-0000-0000-0000-0000000000b1'));
-- cancelamento devolve
UPDATE pos_products SET stock=stock+1 WHERE id='00000000-0000-0000-0000-0000000000a1';
SELECT json_build_object('t','cancela','orf',s('00000000-0000-0000-0000-0000000000a1'),'gem',s('00000000-0000-0000-0000-0000000000b1'));
-- órfã sem gêmea
UPDATE pos_products SET stock=stock-1 WHERE id='00000000-0000-0000-0000-0000000000c1';
SELECT json_build_object('t','sem_gemea','v',s('00000000-0000-0000-0000-0000000000c1'));
-- venda nova com código da órfã nasce na gêmea e baixa a gêmea
INSERT INTO pos_sales VALUES('00000000-0000-0000-0000-0000000000e2','completed','4ade7b44-5043-4ab1-a124-7a6ab5468e29',null,null,null);
INSERT INTO pos_sale_items(sale_id,sku,barcode,quantity,product_name) VALUES('00000000-0000-0000-0000-0000000000e2','100313-PRETO-38','7890397987724',1,'x');
SELECT process_pos_sale_sale_event('00000000-0000-0000-0000-0000000000e2');
SELECT process_pos_sale_sale_event('00000000-0000-0000-0000-0000000000e2');
SELECT json_build_object('t','nova','sku',(SELECT sku FROM pos_sale_items WHERE sale_id='00000000-0000-0000-0000-0000000000e2'),'gem',s('00000000-0000-0000-0000-0000000000b1'),'orf',s('00000000-0000-0000-0000-0000000000a1'));
-- Site/Live continua indo para a Pérola
UPDATE pos_products SET stock=1 WHERE id='00000000-0000-0000-0000-0000000000a3';
SELECT json_build_object('t','site','site',s('00000000-0000-0000-0000-0000000000a3'),'perola',s('00000000-0000-0000-0000-0000000000a2'));
-- variação duplicada (maiúsculas/acentos) é bloqueada
INSERT INTO product_variants(master_id,sku,color,size) VALUES('00000000-0000-0000-0000-0000000000f1','X1','Avelã','34');
DO $$ BEGIN INSERT INTO product_variants(master_id,sku,color,size) VALUES('00000000-0000-0000-0000-0000000000f1','X2','AVELA ','34'); EXCEPTION WHEN unique_violation THEN CREATE TABLE dupok(m text); INSERT INTO dupok VALUES(SQLERRM); END $$;
SELECT json_build_object('t','dup','m',(SELECT m FROM dupok),'n',(SELECT count(*) FROM product_variants WHERE master_id='00000000-0000-0000-0000-0000000000f1'));
