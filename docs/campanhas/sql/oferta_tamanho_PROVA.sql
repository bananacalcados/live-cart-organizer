-- Prova das regras fechadas em 15/12/2026 (inclui as 4 decisões finais) e da decisão 5 de 16/12 (movimentação interna). Tudo roda numa subtransação desfeita no final:
-- nenhuma loja, produto ou movimento fictício fica gravado. Só lê as lojas fictícias (leve).
DO $do$
DECLARE
  v_ref timestamptz := '2026-12-15 12:00:00+00';
  v_a uuid := '60000000-0000-0000-0000-000000000001';
  v_b uuid := '60000000-0000-0000-0000-000000000002';
  r record;
  v_left integer;
  v_n integer;
BEGIN
  BEGIN
    INSERT INTO public.pos_stores (id, name, is_active, is_simulation) VALUES
      (v_a, 'TESTE OFERTA A', true, false), (v_b, 'TESTE OFERTA B', true, false);

    INSERT INTO public.pos_products
      (id, store_id, parent_sku, sku, name, color, size, stock, price, cost_price, is_active, created_at, gender)
    VALUES
      ('50000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-1','TESTE 31 dias','Bege','35',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000002','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-2','TESTE reposição sem zerar','Bege','35',8,100,50,true,v_ref - interval '80 days','Feminino'),
      ('50000000-0000-0000-0000-000000000003','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-3','TESTE zerou e voltou por entrada','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000004','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-4','TESTE zerou e voltou por balanco','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000005','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-5','TESTE zerou e voltou por ajuste','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000006','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-6','TESTE venda depois do lote','Bege','35',4,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000007','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-7','TESTE lote zerado vira excesso','Bege','35',3,100,50,true,v_ref - interval '120 days','Feminino'),
      ('50000000-0000-0000-0000-000000000008','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-8','TESTE 61 dias','Bege','35',1,100,50,true,v_ref - interval '61 days','Feminino'),
      ('50000000-0000-0000-0000-000000000009','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-9','TESTE 91 dias','Bege','35',1,100,50,true,v_ref - interval '91 days','Feminino'),
      ('50000000-0000-0000-0000-000000000010','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-10','TESTE 181 dias','Bege','35',1,100,50,true,v_ref - interval '181 days','Feminino'),
      ('50000000-0000-0000-0000-000000000011','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-11','TESTE piso','Bege','35',1,100,94,true,v_ref - interval '181 days','Feminino'),
      ('50000000-0000-0000-0000-000000000012','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-12','TESTE piso zero','Bege','35',1,100,100,true,v_ref - interval '181 days','Feminino'),
      ('50000000-0000-0000-0000-000000000013','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-13','TESTE sem custo','Bege','35',1,100,NULL,true,v_ref - interval '91 days','Feminino'),
      ('50000000-0000-0000-0000-000000000014','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-14','TESTE transferência origem','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000015','60000000-0000-0000-0000-000000000002','TESTE-OFERTA','TESTE-OF-15','TESTE transferência destino','Bege','35',5,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000016','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-16','TESTE sem movimento','Bege','35',3,100,50,true,v_ref - interval '45 days','Feminino'),
      ('50000000-0000-0000-0000-000000000017','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-17','TESTE devolução em zerado','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000018','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-18','TESTE cancelamento em zerado','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000019','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-19','TESTE entrada sem motivo','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000020','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-20','TESTE lote maior que saldo','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000021','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-21','TESTE tamanho sem_tamanho 21','Bege',NULL,4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000022','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-22','TESTE tamanho sem_tamanho 22','Bege','  ',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000023','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-23','TESTE tamanho ambiguo 23','Bege','P',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000024','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-24','TESTE tamanho ambiguo 24','Bege','Bege/azul',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000025','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-25','TESTE tamanho calçado 25','Bege','35/36',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000026','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-26','TESTE tamanho calçado 26','Bege','28',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000030','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-30','TESTE 10 antigos + 2 novos','Bege','35',12,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000031','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-31','TESTE grade de 2 pares','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000032','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-32','TESTE devoluções','Bege','35',9,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000033','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-33','TESTE período parcial','Bege','35',4,100,50,true,v_ref - interval '40 days','Feminino'),
      ('50000000-0000-0000-0000-000000000034','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-34','TESTE menos de 30 dias de loja','Bege','35',5,100,50,true,v_ref - interval '20 days','Feminino'),
      ('50000000-0000-0000-0000-000000000035','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-35','TESTE excesso custo NULL','Bege','35',6,100,NULL,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000036','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-36','TESTE excesso custo 95','Bege','35',6,100,95,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000037','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-37','TESTE excesso custo 100','Bege','35',6,100,100,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000038','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-38','TESTE balanço positivo','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000039','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-39','TESTE transferência recebida','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000040','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-40','TESTE sem venda em 90 dias','Bege','35',5,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000041','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-41','TESTE dentro da cobertura','Bege','35',2,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000042','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-42','TESTE devolução tardia em zerado','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000043','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-43','TESTE cancelamento tardio em zerado','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000044','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-44','TESTE lote zerado e devolução','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000045','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-45','TESTE compra por nota recente','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000046','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-46','TESTE ajuste sem classificação recente','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000047','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-47','TESTE estorno recente','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000048','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-48','TESTE troca no PDV recente','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000058','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-58','TESTE balanço antigo sem tipo','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000059','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-59','TESTE entrada por etiquetas recente','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000049','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-49','TESTE lote novo 31 dias','Bege','35',4,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000051','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-51','TESTE esgotado e ainda vendendo','Bege','35',4,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000055','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-55','TESTE lote novo com venda depois','Bege','35',5,100,50,true,v_ref - interval '130 days','Feminino'),
      ('50000000-0000-0000-0000-000000000056','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-56','TESTE lote antigo com par continua','Bege','35',4,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000057','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-57','TESTE terceiro lote','Bege','35',3,100,50,true,v_ref - interval '200 days','Feminino'),
      ('50000000-0000-0000-0000-000000000052','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-52','TESTE tamanho fora da numeração 52','Bege','M',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000053','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-53','TESTE tamanho fora da numeração 53','Bege','G',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000054','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-54','TESTE tamanho fora da numeração 54','Bege','Medio',4,100,50,true,v_ref - interval '31 days','Feminino'),
      ('50000000-0000-0000-0000-000000000060','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-60','TESTE tamanho fora da numeração 60','Bege','GG',4,100,50,true,v_ref - interval '31 days','Feminino');

    INSERT INTO public.pos_stock_adjustments
      (store_id, product_id, product_name, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at)
    SELECT v.store_id::uuid, v.product_id::uuid, 'TESTE OFERTA', v.direction, v.quantity, v.previous_stock, v.new_stock,
      v.movement_type, v.reason, v.sale_event, v.created_at
    FROM (VALUES
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000002','in',5,0,5,'entrada','teste',NULL,v_ref - interval '80 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000002','in',3,5,8,'entrada','teste',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000003','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000003','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000003','in',2,0,2,'entrada','teste',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000004','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000004','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000004','in',2,0,2,'balanco','teste',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000005','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000005','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000005','in',2,0,2,'ajuste','teste',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000006','in',5,0,5,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000006','out',1,5,4,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000007','in',2,0,2,'entrada','teste',NULL,v_ref - interval '120 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000007','in',3,2,5,'entrada','teste',NULL,v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000007','out',2,5,3,'venda','pos_sale','sale',v_ref - interval '80 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000008','in',1,0,1,'entrada','teste',NULL,v_ref - interval '61 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000009','in',1,0,1,'entrada','teste',NULL,v_ref - interval '91 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000010','in',1,0,1,'entrada','teste',NULL,v_ref - interval '181 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000011','in',1,0,1,'entrada','teste',NULL,v_ref - interval '181 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000012','in',1,0,1,'entrada','teste',NULL,v_ref - interval '181 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000013','in',1,0,1,'entrada','teste',NULL,v_ref - interval '91 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000014','in',5,0,5,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000014','out',5,5,0,'transferencia','teste',NULL,v_ref - interval '80 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000014','in',2,0,2,'entrada','teste',NULL,v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000002','50000000-0000-0000-0000-000000000015','in',5,0,5,'transferencia','teste',NULL,v_ref - interval '80 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000017','in',2,0,2,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000017','out',2,2,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000017','in',2,0,2,'devolucao','Devolução troca (retorno vendável)',NULL,v_ref - interval '50 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000018','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000018','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000018','in',1,0,1,NULL,'sale_cancelled','cancel',v_ref - interval '50 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000019','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000019','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '80 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000019','in',2,0,2,'entrada',NULL,NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000020','in',5,0,5,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000020','out',3,5,2,'ajuste','perda',NULL,v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000021','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000022','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000023','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000024','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000025','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000026','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000030','in',14,0,14,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000030','out',1,14,13,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000030','out',1,13,12,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000030','out',1,12,11,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000030','out',1,11,10,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000030','in',2,10,12,'entrada','teste',NULL,v_ref - interval '1 hour'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000031','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000031','in',2,1,3,'entrada','teste',NULL,v_ref - interval '50 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000031','out',1,3,2,'venda','pos_sale','sale',v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','in',1,6,7,'devolucao','expedicao_item_removido',NULL,v_ref - interval '5 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','in',1,7,8,'entrada','Devolução troca (retorno vendável)',NULL,v_ref - interval '4 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000032','in',1,8,9,NULL,'sale_cancelled','cancel',v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000033','in',6,0,6,'entrada','teste',NULL,v_ref - interval '40 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000033','out',1,6,5,'venda','pos_sale','sale',v_ref - interval '25 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000033','out',1,5,4,'venda','pos_sale','sale',v_ref - interval '5 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000034','out',1,6,5,'venda','pos_sale','sale',v_ref - interval '5 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000035','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000035','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000035','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000035','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000035','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000036','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000036','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000036','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000036','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000036','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000037','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000037','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000037','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000037','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000037','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000038','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000038','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000038','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000038','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000038','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000038','in',2,6,8,'balanco','Balanço por etiquetas',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000039','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000039','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000039','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000039','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000039','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000039','in',2,6,8,'transferencia','Transferência T-TESTE',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000040','in',5,0,5,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000041','in',6,0,6,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000041','out',1,6,5,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000041','out',1,5,4,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000041','out',1,4,3,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000041','out',1,3,2,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000042','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000042','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000042','in',1,0,1,'devolucao','expedicao_item_removido',NULL,v_ref - interval '30 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000043','in',1,0,1,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000043','out',1,1,0,'venda','pos_sale','sale',v_ref - interval '95 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000043','in',1,0,1,NULL,'sale_cancelled','cancel',v_ref - interval '2 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000044','in',3,0,3,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000044','out',3,3,0,'transferencia','teste',NULL,v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000044','in',1,0,1,'devolucao','expedicao_item_removido',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000045','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000045','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000045','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000045','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000045','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000045','in',2,6,8,'entrada','Entrada NF 123 item 1',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000046','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000046','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000046','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000046','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000046','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000046','in',2,6,8,'ajuste','Ajuste direto sem classificação (blindagem automática)',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000047','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000047','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000047','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000047','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000047','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000047','in',2,6,8,'ajuste','Estorno do lote de etiquetas 12',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000048','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000048','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000048','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000048','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000048','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000048','in',2,6,8,'entrada','Troca PDV – TESTE',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000058','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000058','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000058','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000058','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000058','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000058','in',2,6,8,NULL,'Balanço para 8',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000059','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000059','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000059','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000059','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000059','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000059','in',2,6,8,'entrada','Entrada por etiquetas (lote 12)',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000049','in',2,0,2,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000049','in',4,2,6,'entrada','teste',NULL,v_ref - interval '65 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000049','out',1,6,5,'venda','pos_sale','sale',v_ref - interval '40 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000049','out',1,5,4,'venda','pos_sale','sale',v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000051','in',2,0,2,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000051','in',6,2,8,'entrada','teste',NULL,v_ref - interval '65 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000051','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '40 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000051','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000051','out',1,6,5,'venda','pos_sale','sale',v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000051','out',1,5,4,'venda','pos_sale','sale',v_ref - interval '8 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000055','in',2,0,2,'entrada','teste',NULL,v_ref - interval '130 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000055','in',6,2,8,'entrada','teste',NULL,v_ref - interval '95 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000055','out',2,8,6,'venda','pos_sale','sale',v_ref - interval '80 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000055','out',1,6,5,'venda','pos_sale','sale',v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000056','in',5,0,5,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000056','out',1,5,4,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000057','in',1,0,1,'entrada','teste',NULL,v_ref - interval '200 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000057','in',1,1,2,'entrada','teste',NULL,v_ref - interval '160 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000057','out',1,2,1,'venda','pos_sale','sale',v_ref - interval '150 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000057','in',3,1,4,'entrada','teste',NULL,v_ref - interval '110 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000057','out',1,4,3,'venda','pos_sale','sale',v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000052','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000053','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000054','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000060','in',4,0,4,'entrada','teste',NULL,v_ref - interval '31 days')
    ) AS v(store_id, product_id, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at);

    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000001';
    IF NOT FOUND OR NOT COALESCE((r.regra_aplicada='lote_parado' AND r.lote_origem='primeiro' AND r.pares_lote=4 AND r.pares_em_oferta=4 AND r.desconto_pct=10 AND r.preco_cheio=100 AND r.preco_com_desconto=90 AND r.pares_excesso=0 AND r.quantidade_ofertada_no_calculo=4 AND r.calculado_em=v_ref AND r.motivo_exclusao IS NULL), false) THEN
      RAISE EXCEPTION 'FALHA 1 (1e: 31 dias sem vender = lote de 4 a 10%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 1: 1e: 31 dias sem vender = lote de 4 a 10%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000002';
    IF NOT FOUND OR NOT COALESCE((r.pares_lote=5 AND r.pares_restantes_lote=5 AND r.saldo_atual=8 AND r.desconto_pct=15 AND r.pares_em_oferta=5), false) THEN
      RAISE EXCEPTION 'FALHA 2 (reposição sem zerar não aumenta o lote): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 2: reposição sem zerar não aumenta o lote';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000003';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=20 AND r.pares_lote=0 AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='recem_chegado' AND r.saldo_antigo=0 AND r.pares_em_oferta=0), false) THEN
      RAISE EXCEPTION 'FALHA 3 (1c: zero + entrada reinicia o relógio): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 3: 1c: zero + entrada reinicia o relógio';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000004';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=20 AND r.pares_lote=0 AND r.lote_motivo_exclusao='sem_lote_30_dias' AND r.entradas_reposicao_30d=0 AND r.entradas_balanco_30d=2 AND r.saldo_antigo=2 AND r.regra_aplicada='excesso' AND r.pares_em_oferta=1 AND r.desconto_pct=10), false) THEN
      RAISE EXCEPTION 'FALHA 4 (1c + D1: zero + balanço reinicia o relógio do lote parado, mas no excesso os pares achados são antigos (1 em oferta)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 4: 1c + D1: zero + balanço reinicia o relógio do lote parado, mas no excesso os pares achados são antigos (1 em oferta)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000005';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=20 AND r.pares_lote=0 AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='recem_chegado' AND r.saldo_antigo=0 AND r.pares_em_oferta=0), false) THEN
      RAISE EXCEPTION 'FALHA 5 (1c: zero + ajuste reinicia o relógio): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 5: 1c: zero + ajuste reinicia o relógio';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000006';
    IF NOT FOUND OR NOT COALESCE((r.pares_lote=5 AND r.pares_lote_vendidos=1 AND r.pares_restantes_lote=4 AND r.dias_parado=100 AND r.desconto_pct=25 AND r.pares_excesso=3 AND r.regra_candidata='lote_parado' AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=4 AND r.preco_com_desconto=75), false) THEN
      RAISE EXCEPTION 'FALHA 6 (2f: sobreposição - vale o lote parado (4 pares a 25%%), sem somar os 3 do excesso): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 6: 2f: sobreposição - vale o lote parado (4 pares a 25%%), sem somar os 3 do excesso';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000007';
    IF NOT FOUND OR NOT COALESCE((r.lote_origem='novo_apos_esgotar' AND r.pares_lote=3 AND r.pares_lote_vendidos=0 AND r.pares_restantes_lote=3 AND r.dias_parado=80 AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=3 AND r.desconto_pct=15 AND r.preco_com_desconto=85), false) THEN
      RAISE EXCEPTION 'FALHA 7 (3: lote antigo esgotado e 80 dias sem venda = lote novo de 3 a 15%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 7: 3: lote antigo esgotado e 80 dias sem venda = lote novo de 3 a 15%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000008';
    IF NOT FOUND OR NOT COALESCE((r.desconto_pct=15 AND r.preco_com_desconto=85), false) THEN
      RAISE EXCEPTION 'FALHA 8 (faixa 61 dias = 15%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 8: faixa 61 dias = 15%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000009';
    IF NOT FOUND OR NOT COALESCE((r.desconto_pct=25 AND r.preco_com_desconto=75), false) THEN
      RAISE EXCEPTION 'FALHA 9 (faixa 91 dias = 25%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 9: faixa 91 dias = 25%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000010';
    IF NOT FOUND OR NOT COALESCE((r.desconto_pct=50 AND r.preco_com_desconto=50), false) THEN
      RAISE EXCEPTION 'FALHA 10 (faixa 181 dias = 50%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 10: faixa 181 dias = 50%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000011';
    IF NOT FOUND OR NOT COALESCE((r.desconto_pct=50 AND r.preco_com_desconto=94 AND r.desconto_efetivo_pct=6 AND r.regra_aplicada='lote_parado'), false) THEN
      RAISE EXCEPTION 'FALHA 11 (piso de custo segura em R$ 94): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 11: piso de custo segura em R$ 94';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000012';
    IF NOT FOUND OR NOT COALESCE((r.regra_aplicada='nenhuma' AND r.motivo_exclusao='piso_custo' AND r.preco_com_desconto=100 AND r.pares_em_oferta=0), false) THEN
      RAISE EXCEPTION 'FALHA 12 (piso sem desconto fica fora): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 12: piso sem desconto fica fora';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000013';
    IF NOT FOUND OR NOT COALESCE((r.regra_aplicada='nenhuma' AND r.regra_candidata='lote_parado' AND r.motivo_exclusao='sem_custo' AND r.preco_com_desconto IS NULL AND r.pares_em_oferta=0), false) THEN
      RAISE EXCEPTION 'FALHA 13 (sem custo fica fora): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 13: sem custo fica fora';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000014';
    IF NOT FOUND OR NOT COALESCE((r.pares_lote=0 AND r.dias_parado=10 AND r.motivo_exclusao='sem_lote_30_dias'), false) THEN
      RAISE EXCEPTION 'FALHA 14 (transferência zera a origem): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 14: transferência zera a origem';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000016';
    IF NOT FOUND OR NOT COALESCE((r.pares_lote=3 AND r.data_estimada AND r.dias_parado=45 AND r.regra_aplicada='lote_parado'), false) THEN
      RAISE EXCEPTION 'FALHA 15 (sem movimento usa a criação e marca data estimada): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 15: sem movimento usa a criação e marca data estimada';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000017';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=70 AND r.desconto_pct=15 AND r.pares_lote=2 AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=2 AND r.entradas_reposicao_30d=0), false) THEN
      RAISE EXCEPTION 'FALHA 16 (1a: devolução em tamanho zerado não reinicia): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 16: 1a: devolução em tamanho zerado não reinicia';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000018';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=70 AND r.desconto_pct=15 AND r.pares_lote=1 AND r.regra_aplicada='lote_parado'), false) THEN
      RAISE EXCEPTION 'FALHA 17 (1a: cancelamento em tamanho zerado não reinicia): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 17: 1a: cancelamento em tamanho zerado não reinicia';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000019';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=20 AND r.pares_lote=0), false) THEN
      RAISE EXCEPTION 'FALHA 18 (entrada sem motivo reinicia): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 18: entrada sem motivo reinicia';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000020';
    IF NOT FOUND OR NOT COALESCE((r.pares_lote=5 AND r.pares_lote_vendidos=0 AND r.pares_restantes_lote=2 AND r.pares_em_oferta=2 AND r.saldo_atual=2), false) THEN
      RAISE EXCEPTION 'FALHA 19 (1b: lote limitado ao saldo atual): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 19: 1b: lote limitado ao saldo atual';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000021';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='sem_tamanho' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='sem_tamanho' AND r.lote_motivo_exclusao='sem_tamanho' AND r.pares_em_oferta=0 AND r.regra_candidata='lote_parado' AND r.pares_restantes_lote=4), false) THEN
      RAISE EXCEPTION 'FALHA 20 (1d: sem_tamanho fica fora e continua listável): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 20: 1d: sem_tamanho fica fora e continua listável';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000022';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='sem_tamanho' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='sem_tamanho' AND r.lote_motivo_exclusao='sem_tamanho' AND r.pares_em_oferta=0 AND r.regra_candidata='lote_parado' AND r.pares_restantes_lote=4), false) THEN
      RAISE EXCEPTION 'FALHA 21 (1d: sem_tamanho fica fora e continua listável): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 21: 1d: sem_tamanho fica fora e continua listável';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000023';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='fora_numeracao' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='tamanho_fora_numeracao' AND r.lote_motivo_exclusao='tamanho_fora_numeracao' AND r.pares_em_oferta=0 AND r.regra_candidata='lote_parado' AND r.pares_restantes_lote=4), false) THEN
      RAISE EXCEPTION 'FALHA 22 (1d: fora da numeração fica fora e continua listável): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 22: 1d: fora da numeração fica fora e continua listável';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000024';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='fora_numeracao' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='tamanho_fora_numeracao' AND r.lote_motivo_exclusao='tamanho_fora_numeracao' AND r.pares_em_oferta=0 AND r.regra_candidata='lote_parado' AND r.pares_restantes_lote=4), false) THEN
      RAISE EXCEPTION 'FALHA 23 (1d: fora da numeração fica fora e continua listável): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 23: 1d: fora da numeração fica fora e continua listável';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000025';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='calcado' AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=4), false) THEN
      RAISE EXCEPTION 'FALHA 24 (1d: faixa 35/36 e infantil entram): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 24: 1d: faixa 35/36 e infantil entram';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000026';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='calcado' AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=4), false) THEN
      RAISE EXCEPTION 'FALHA 25 (1d: faixa 35/36 e infantil entram): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 25: 1d: faixa 35/36 e infantil entram';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000030';
    IF NOT FOUND OR NOT COALESCE((r.vendas_90d=4 AND r.vendas_30d=1 AND r.vendas_60d=2 AND r.entradas_reposicao_30d=2 AND r.saldo_antigo=10 AND r.pares_excesso=7 AND r.regra_aplicada='excesso' AND r.pares_em_oferta=7 AND r.desconto_pct=10 AND r.preco_com_desconto=90 AND r.quantidade_ofertada_no_calculo=7 AND r.lote_motivo_exclusao='sem_lote_30_dias' AND NOT r.periodo_giro_parcial AND r.cobertura_dias=270), false) THEN
      RAISE EXCEPTION 'FALHA 26 (2c/2d/2e: 10 antigos + 2 de hoje -> só os 10 participam; excesso 7 a 10%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 26: 2c/2d/2e: 10 antigos + 2 de hoje -> só os 10 participam; excesso 7 a 10%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000031';
    IF NOT FOUND OR NOT COALESCE((r.vendas_90d=1 AND r.saldo_antigo=2 AND r.pares_excesso=1 AND r.regra_aplicada='excesso' AND r.pares_em_oferta=1), false) THEN
      RAISE EXCEPTION 'FALHA 27 (2b: grade de 2 pares com 1 venda oferta 1 par, sem mínimo de vendas): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 27: 2b: grade de 2 pares com 1 venda oferta 1 par, sem mínimo de vendas';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000032';
    IF NOT FOUND OR NOT COALESCE((r.vendas_90d=4 AND r.entradas_reposicao_30d=0 AND r.saldo_antigo=9 AND r.pares_excesso=6 AND r.regra_aplicada='excesso'), false) THEN
      RAISE EXCEPTION 'FALHA 28 (2c/2d: devolução, troca e cancelamento não são entrada nova nem venda negativa): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 28: 2c/2d: devolução, troca e cancelamento não são entrada nova nem venda negativa';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000033';
    IF NOT FOUND OR NOT COALESCE((r.periodo_giro_parcial AND r.periodo_giro_dias=40 AND r.saldo_antigo=4 AND r.pares_excesso=1 AND r.regra_aplicada='excesso'), false) THEN
      RAISE EXCEPTION 'FALHA 29 (2d: média pelo período de existência (40 dias), marcada como parcial): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 29: 2d: média pelo período de existência (40 dias), marcada como parcial';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000034';
    IF NOT FOUND OR NOT COALESCE((r.saldo_antigo=0 AND r.pares_excesso=0 AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='recem_chegado'), false) THEN
      RAISE EXCEPTION 'FALHA 30 (2c: variação com menos de 30 dias não participa): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 30: 2c: variação com menos de 30 dias não participa';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000035';
    IF NOT FOUND OR NOT COALESCE((r.pares_excesso=3 AND r.regra_candidata='excesso' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='sem_custo' AND r.pares_em_oferta=0), false) THEN
      RAISE EXCEPTION 'FALHA 31 (2e: excesso sem custo fica fora): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 31: 2e: excesso sem custo fica fora';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000036';
    IF NOT FOUND OR NOT COALESCE((r.regra_aplicada='excesso' AND r.preco_com_desconto=95 AND r.desconto_efetivo_pct=5 AND r.pares_em_oferta=3), false) THEN
      RAISE EXCEPTION 'FALHA 32 (2e: piso de custo no excesso): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 32: 2e: piso de custo no excesso';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000037';
    IF NOT FOUND OR NOT COALESCE((r.regra_aplicada='nenhuma' AND r.motivo_exclusao='piso_custo'), false) THEN
      RAISE EXCEPTION 'FALHA 33 (2e: excesso sem margem fica fora): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 33: 2e: excesso sem margem fica fora';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000038';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=0 AND r.entradas_balanco_30d=2 AND r.saldo_antigo=8 AND r.pares_excesso=5 AND r.regra_aplicada='excesso' AND r.pares_em_oferta=5), false) THEN
      RAISE EXCEPTION 'FALHA 34 (D1: balanço por etiquetas nos últimos 30 dias NÃO reduz o saldo antigo (8 antigos, excesso 5)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 34: D1: balanço por etiquetas nos últimos 30 dias NÃO reduz o saldo antigo (8 antigos, excesso 5)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000039';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=2 AND r.entradas_balanco_30d=0 AND r.saldo_antigo=6 AND r.pares_excesso=3), false) THEN
      RAISE EXCEPTION 'FALHA 35 (2c: transferência recebida conta como entrada nova): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 35: 2c: transferência recebida conta como entrada nova';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000040';
    IF NOT FOUND OR NOT COALESCE((r.vendas_90d=0 AND r.pares_excesso=0 AND r.cobertura_dias IS NULL AND r.regra_aplicada='lote_parado'), false) THEN
      RAISE EXCEPTION 'FALHA 36 (2b: sem venda em 90 dias é só regra 1): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 36: 2b: sem venda em 90 dias é só regra 1';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000041';
    IF NOT FOUND OR NOT COALESCE((r.pares_excesso=0 AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='dentro_da_cobertura'), false) THEN
      RAISE EXCEPTION 'FALHA 37 (saldo dentro de 60 dias de giro não tem oferta): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 37: saldo dentro de 60 dias de giro não tem oferta';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000042';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=70 AND r.desconto_pct=15 AND r.pares_lote=1 AND r.pares_restantes_lote=1 AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=1 AND r.lote_criado_em = v_ref - interval '30 days'), false) THEN
      RAISE EXCEPTION 'FALHA R1 (1a: devolução que volta mais de 30 dias depois de zerar entra no lote sem reiniciar o relógio): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK R1: 1a: devolução que volta mais de 30 dias depois de zerar entra no lote sem reiniciar o relógio';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000043';
    IF NOT FOUND OR NOT COALESCE((r.dias_parado=95 AND r.desconto_pct=25 AND r.pares_lote=1 AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=1), false) THEN
      RAISE EXCEPTION 'FALHA R2 (1a: cancelamento tardio herda os 95 dias do período): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK R2: 1a: cancelamento tardio herda os 95 dias do período';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000044';
    IF NOT FOUND OR NOT COALESCE((r.pares_lote=1 AND r.pares_restantes_lote=1 AND r.dias_parado=100 AND r.desconto_pct=25 AND r.pares_em_oferta=1), false) THEN
      RAISE EXCEPTION 'FALHA R3 (lote que zerou não volta com a quantidade antiga; só o par devolvido entra): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK R3: lote que zerou não volta com a quantidade antiga; só o par devolvido entra';

    -- Decisões finais de 15/12 (balanço, P/M/G, lote novo, ajuste/estorno).
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000045';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=2 AND r.entradas_balanco_30d=0 AND r.saldo_antigo=6 AND r.pares_excesso=3 AND r.regra_aplicada='excesso' AND r.pares_em_oferta=3), false) THEN
      RAISE EXCEPTION 'FALHA F1 (D1: compra por nota nos últimos 30 dias reduz o saldo antigo (6 antigos, excesso 3)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F1: D1: compra por nota nos últimos 30 dias reduz o saldo antigo (6 antigos, excesso 3)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000059';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=2 AND r.entradas_balanco_30d=0 AND r.saldo_antigo=6 AND r.pares_excesso=3), false) THEN
      RAISE EXCEPTION 'FALHA F2 (D1: entrada por etiquetas (mercadoria nova) reduz o saldo antigo): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F2: D1: entrada por etiquetas (mercadoria nova) reduz o saldo antigo';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000046';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=2 AND r.saldo_antigo=6 AND r.pares_excesso=3), false) THEN
      RAISE EXCEPTION 'FALHA F3 (D4: ajuste sem classificação continua contando como entrada nova): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F3: D4: ajuste sem classificação continua contando como entrada nova';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000047';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=2 AND r.saldo_antigo=6 AND r.pares_excesso=3), false) THEN
      RAISE EXCEPTION 'FALHA F4 (D4: estorno continua contando como entrada nova): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F4: D4: estorno continua contando como entrada nova';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000048';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=0 AND r.entradas_balanco_30d=0 AND r.saldo_antigo=8 AND r.pares_excesso=5), false) THEN
      RAISE EXCEPTION 'FALHA F5 (troca feita no PDV é par antigo voltando: não é entrada nova): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F5: troca feita no PDV é par antigo voltando: não é entrada nova';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000058';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=0 AND r.entradas_balanco_30d=2 AND r.saldo_antigo=8 AND r.pares_excesso=5), false) THEN
      RAISE EXCEPTION 'FALHA F6 (D1: balanço antigo sem tipo gravado também não reduz): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F6: D1: balanço antigo sem tipo gravado também não reduz';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000049';
    IF NOT FOUND OR NOT COALESCE((r.lote_origem='novo_apos_esgotar' AND r.pares_lote=4 AND r.pares_lote_vendidos=0 AND r.pares_restantes_lote=4 AND r.dias_parado=31 AND r.inicio_periodo_parado=v_ref - interval '31 days' AND r.lote_criado_em=v_ref - interval '1 day' AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=4 AND r.desconto_pct=10 AND r.preco_com_desconto=90), false) THEN
      RAISE EXCEPTION 'FALHA F7 (D3: lote antigo esgotado + pares novos + 31 dias sem venda = lote novo de 4 a 10%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F7: D3: lote antigo esgotado + pares novos + 31 dias sem venda = lote novo de 4 a 10%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000051';
    IF NOT FOUND OR NOT COALESCE((r.lote_origem='primeiro' AND r.pares_lote=2 AND r.pares_restantes_lote=0 AND r.lote_motivo_exclusao='lote_zerado' AND r.regra_candidata='excesso' AND r.regra_aplicada='excesso' AND r.pares_em_oferta=1 AND r.desconto_pct=10), false) THEN
      RAISE EXCEPTION 'FALHA F8 (D3: lote antigo esgotado mas ainda vendendo = sem lote (só o excesso de 1 par)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F8: D3: lote antigo esgotado mas ainda vendendo = sem lote (só o excesso de 1 par)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000055';
    IF NOT FOUND OR NOT COALESCE((r.lote_origem='novo_apos_esgotar' AND r.pares_lote=6 AND r.pares_lote_vendidos=1 AND r.pares_restantes_lote=5 AND r.dias_parado=80 AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=5 AND r.desconto_pct=15), false) THEN
      RAISE EXCEPTION 'FALHA F9 (D3: lote novo segue a mesma mecânica (6 no lote, 1 vendido depois, 5 em oferta, 80 dias = 15%%)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F9: D3: lote novo segue a mesma mecânica (6 no lote, 1 vendido depois, 5 em oferta, 80 dias = 15%%)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000056';
    IF NOT FOUND OR NOT COALESCE((r.lote_origem='primeiro' AND r.pares_lote=5 AND r.pares_lote_vendidos=1 AND r.pares_restantes_lote=4 AND r.dias_parado=100 AND r.desconto_pct=25 AND r.pares_em_oferta=4), false) THEN
      RAISE EXCEPTION 'FALHA F10 (D3: lote antigo que ainda tem par não é trocado por período posterior): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F10: D3: lote antigo que ainda tem par não é trocado por período posterior';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000057';
    IF NOT FOUND OR NOT COALESCE((r.lote_origem='novo_apos_esgotar' AND r.pares_lote=3 AND r.pares_restantes_lote=3 AND r.dias_parado=100 AND r.desconto_pct=25 AND r.pares_em_oferta=3), false) THEN
      RAISE EXCEPTION 'FALHA F11 (D3: dois lotes esgotados em sequência = terceiro lote de 3 a 25%%): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F11: D3: dois lotes esgotados em sequência = terceiro lote de 3 a 25%%';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000052';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='fora_numeracao' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='tamanho_fora_numeracao' AND r.pares_em_oferta=0 AND r.preco_com_desconto IS NOT NULL), false) THEN
      RAISE EXCEPTION 'FALHA F12 (D2: tamanho P/M/G/texto fica fora de vez): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F12: D2: tamanho P/M/G/texto fica fora de vez';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000053';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='fora_numeracao' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='tamanho_fora_numeracao' AND r.pares_em_oferta=0 AND r.preco_com_desconto IS NOT NULL), false) THEN
      RAISE EXCEPTION 'FALHA F13 (D2: tamanho P/M/G/texto fica fora de vez): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F13: D2: tamanho P/M/G/texto fica fora de vez';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000054';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='fora_numeracao' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='tamanho_fora_numeracao' AND r.pares_em_oferta=0 AND r.preco_com_desconto IS NOT NULL), false) THEN
      RAISE EXCEPTION 'FALHA F14 (D2: tamanho P/M/G/texto fica fora de vez): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F14: D2: tamanho P/M/G/texto fica fora de vez';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000060';
    IF NOT FOUND OR NOT COALESCE((r.tamanho_status='fora_numeracao' AND r.regra_aplicada='nenhuma' AND r.motivo_exclusao='tamanho_fora_numeracao' AND r.pares_em_oferta=0 AND r.preco_com_desconto IS NOT NULL), false) THEN
      RAISE EXCEPTION 'FALHA F15 (D2: tamanho P/M/G/texto fica fora de vez): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK F15: D2: tamanho P/M/G/texto fica fora de vez';

    -- Decisão 5 (16/12): movimentação interna gravada como transferência.
    INSERT INTO public.pos_products
      (id, store_id, parent_sku, sku, name, color, size, stock, price, cost_price, is_active, created_at, gender)
    VALUES
      ('50000000-0000-0000-0000-000000000061','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-61','TESTE interno sobre zerado','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000062','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-62','TESTE transferência real sobre zerado','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000063','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-63','TESTE unificação recente','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000064','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-64','TESTE transferência antiga entre lojas','Bege','35',8,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000065','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-65','TESTE três internos recentes','Bege','35',9,100,50,true,v_ref - interval '100 days','Feminino'),
      ('50000000-0000-0000-0000-000000000066','60000000-0000-0000-0000-000000000001','TESTE-OFERTA','TESTE-OF-66','TESTE interno antes de 30 dias','Bege','35',1,100,50,true,v_ref - interval '100 days','Feminino');
    INSERT INTO public.pos_stock_adjustments
      (store_id, product_id, product_name, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at)
    SELECT v.store_id::uuid, v.product_id::uuid, 'TESTE OFERTA', v.direction, v.quantity, v.previous_stock, v.new_stock,
      v.movement_type, v.reason, v.sale_event, v.created_at
    FROM (VALUES
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000061','in',2,0,2,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000061','out',2,2,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000061','in',1,0,1,'transferencia','Movimento da Site/Live redirecionado para a Pérola',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000062','in',2,0,2,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000062','out',2,2,0,'venda','pos_sale','sale',v_ref - interval '70 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000062','in',1,0,1,'transferencia','Transferência T-123 (Loja Centro → Loja Perola)',NULL,v_ref - interval '20 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000063','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000063','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000063','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000063','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000063','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000064','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000064','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000064','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000064','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000064','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','in',10,0,10,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','out',1,10,9,'venda','pos_sale','sale',v_ref - interval '85 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','out',1,9,8,'venda','pos_sale','sale',v_ref - interval '60 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','out',1,8,7,'venda','pos_sale','sale',v_ref - interval '35 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','out',1,7,6,'venda','pos_sale','sale',v_ref - interval '10 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000063','in',2,6,8,'transferencia','Unificação de cadastro duplicado (saldo vindo de 123-PRETO-35)',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000064','in',2,6,8,'transferencia','Transferência entre lojas (Loja Centro → Loja Perola)',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','in',1,6,7,'transferencia','Reserva de pedido pendente movida da Site/Live para a Pérola (1/2)',NULL,v_ref - interval '5 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','in',1,7,8,'transferencia','Saldo da Site/Live movido para a Pérola (1/2)',NULL,v_ref - interval '4 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000065','in',1,8,9,'transferencia','Movimento de cadastro duplicado redirecionado (A-35 → B-35)',NULL,v_ref - interval '3 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000066','in',2,0,2,'entrada','teste',NULL,v_ref - interval '100 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000066','out',2,2,0,'venda','pos_sale','sale',v_ref - interval '25 days'),
      ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000066','in',1,0,1,'transferencia','Movimento da Site/Live redirecionado para a Pérola',NULL,v_ref - interval '5 days')
    ) AS v(store_id, product_id, direction, quantity, previous_stock, new_stock, movement_type, reason, sale_event, created_at);
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000061';
    IF NOT FOUND OR NOT COALESCE((r.inicio_periodo_parado = v_ref - interval '70 days' AND r.dias_parado=70 AND r.desconto_pct=15 AND r.pares_lote=1 AND r.pares_restantes_lote=1 AND r.regra_aplicada='lote_parado' AND r.pares_em_oferta=1 AND r.lote_criado_em = v_ref - interval '20 days' AND r.entradas_reposicao_30d=0 AND r.entradas_internas_30d=1), false) THEN
      RAISE EXCEPTION 'FALHA I1 (D5: movimentação interna sobre tamanho zerado NÃO reinicia o relógio (70 dias, 15%%, lote nasce na chegada do par)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK I1: D5: movimentação interna sobre tamanho zerado NÃO reinicia o relógio (70 dias, 15%%, lote nasce na chegada do par)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000062';
    IF NOT FOUND OR NOT COALESCE((r.inicio_periodo_parado = v_ref - interval '20 days' AND r.dias_parado=20 AND r.pares_lote=0 AND r.regra_aplicada='nenhuma' AND r.lote_motivo_exclusao='sem_lote_30_dias' AND r.entradas_reposicao_30d=1 AND r.entradas_internas_30d=0), false) THEN
      RAISE EXCEPTION 'FALHA I2 (D5: transferência real (T-nnn) sobre tamanho zerado continua reiniciando o relógio): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK I2: D5: transferência real (T-nnn) sobre tamanho zerado continua reiniciando o relógio';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000063';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=0 AND r.entradas_internas_30d=2 AND r.entradas_balanco_30d=0 AND r.saldo_antigo=8 AND r.pares_excesso=5 AND r.regra_aplicada='excesso' AND r.pares_em_oferta=5 AND r.desconto_pct=10), false) THEN
      RAISE EXCEPTION 'FALHA I3 (D5: unificação de cadastro nos últimos 30 dias NÃO vira chegada (8 antigos, excesso 5)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK I3: D5: unificação de cadastro nos últimos 30 dias NÃO vira chegada (8 antigos, excesso 5)';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000064';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=2 AND r.entradas_internas_30d=0 AND r.saldo_antigo=6 AND r.pares_excesso=3), false) THEN
      RAISE EXCEPTION 'FALHA I4 (D5: transferência real entre lojas (lançamento antigo, sem número) continua contando como chegada): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK I4: D5: transferência real entre lojas (lançamento antigo, sem número) continua contando como chegada';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000065';
    IF NOT FOUND OR NOT COALESCE((r.entradas_reposicao_30d=0 AND r.entradas_internas_30d=3 AND r.saldo_antigo=9 AND r.pares_excesso=6), false) THEN
      RAISE EXCEPTION 'FALHA I5 (D5: reserva/saldo movido da Site/Live e redirecionamento de cadastro duplicado também não são chegada): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK I5: D5: reserva/saldo movido da Site/Live e redirecionamento de cadastro duplicado também não são chegada';
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_a) WHERE product_id = '50000000-0000-0000-0000-000000000066';
    IF NOT FOUND OR NOT COALESCE((r.inicio_periodo_parado = v_ref - interval '25 days' AND r.dias_parado=25 AND r.pares_lote=0 AND r.regra_aplicada='nenhuma' AND r.lote_motivo_exclusao='sem_lote_30_dias' AND r.entradas_reposicao_30d=0 AND r.entradas_internas_30d=1), false) THEN
      RAISE EXCEPTION 'FALHA I6 (D5: interno sobre zerado antes de 30 dias da última venda não reinicia (segue contando da última venda)): %', to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK I6: D5: interno sobre zerado antes de 30 dias da última venda não reinicia (segue contando da última venda)';

    -- Filtro por loja e transferência no destino.
    SELECT count(*) INTO v_n FROM public.campanha_oferta_tamanho(v_ref, v_b);
    SELECT * INTO r FROM public.campanha_oferta_tamanho(v_ref, v_b) WHERE product_id = '50000000-0000-0000-0000-000000000015';
    IF v_n <> 1 OR NOT COALESCE((r.pares_lote=5 AND r.dias_parado=80 AND r.desconto_pct=15 AND r.regra_aplicada='lote_parado'), false) THEN
      RAISE EXCEPTION 'FALHA 38 (transferência inicia o relógio no destino / filtro por loja): % linhas, %', v_n, to_jsonb(r)::text;
    END IF;
    RAISE NOTICE 'OK 38: transferência inicia o relógio no destino; filtro por loja devolve só a loja pedida';

    -- Casca compatível: true é recusado (cenário único) e false continua respondendo no formato antigo.
    BEGIN
      PERFORM 1 FROM public.campanha_lote_parado(true, v_ref) LIMIT 1;
      RAISE EXCEPTION 'FALHA 39: campanha_lote_parado(true) deveria ser recusado';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'Regra fechada em 15/12/2026%' THEN RAISE; END IF;
    END;
    -- Data antiga de propósito: percorre o formato inteiro sem ler o histórico de movimentos.
    SELECT count(*) INTO v_n FROM public.campanha_lote_parado(false, '2000-01-01 00:00:00+00')
      WHERE store_id = v_a AND motivo_exclusao IS NOT NULL;
    IF v_n < 1 THEN RAISE EXCEPTION 'FALHA 39: casca compatível não devolveu linhas'; END IF;
    RAISE NOTICE 'OK 39: casca compatível recusa true e responde com false';

    RAISE EXCEPTION 'OFERTA_PROVA_ROLLBACK';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'OFERTA_PROVA_ROLLBACK' THEN
        RAISE;
      END IF;
  END;

  SELECT count(*) INTO v_left FROM public.pos_stores WHERE id IN (v_a, v_b);
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou loja fictícia: %', v_left; END IF;
  SELECT count(*) INTO v_left FROM public.pos_products WHERE store_id IN (v_a, v_b) OR parent_sku = 'TESTE-OFERTA';
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou produto fictício: %', v_left; END IF;
  SELECT count(*) INTO v_left FROM public.pos_stock_adjustments WHERE store_id IN (v_a, v_b);
  IF v_left <> 0 THEN RAISE EXCEPTION 'Sobrou movimento fictício: %', v_left; END IF;
  RAISE NOTICE 'PROVA CONCLUÍDA: 63 grupos passaram; todos os dados fictícios foram desfeitos.';
END;
$do$;
