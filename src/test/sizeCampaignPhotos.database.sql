-- Banco descartável, sem TCP. Campanha por tamanho — fotos no WhatsApp ao aceitar; jamais roda no banco da loja.
\ir sizeCampaign.database.sql
\ir ../../drizzle/migrations/0472_campanha_tamanho_fotos_no_whatsapp.sql
\ir ../../drizzle/migrations/0473_campanha_tamanho_fotos_jpg.sql
\ir ../../drizzle/migrations/0474_campanha_tamanho_fotos_teste_repetido.sql
\ir ../../drizzle/migrations/0475_campanha_tamanho_previa.sql
CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.objects(bucket_id text, name text);
\ir sizeCampaignPhotoIa.migration.sql
ALTER TABLE pos_products ADD COLUMN IF NOT EXISTS category text;
\ir sizeCampaignPhotoMix.migration.sql

DO $$ DECLARE adm text:='aaaaaaaa-1111-4000-8000-000000000001'; inst uuid:='99999999-0000-4000-8000-000000000001';
 rid uuid; ev uuid; j jsonb; m1 uuid; m2 uuid; mt uuid; f uuid; n integer; hoje date := current_date; d uuid := gen_random_uuid();
 p1 uuid:='00000000-0000-4000-8000-000000000001'; p2 uuid:='00000000-0000-4000-8000-000000000002'; p3 uuid:='00000000-0000-4000-8000-000000000003';
 q1 uuid:='00000000-0000-4000-8000-00000000000a'; q2 uuid:='00000000-0000-4000-8000-00000000000b';
BEGIN
 SELECT id, event_id INTO rid, ev FROM campanha_tamanho_rotinas WHERE nome='Prova';
 -- Vitrine do dia, número 36: modelo PROVA (p1 20%, p2 50%, p3 30%) e modelo OUTRO (q1 40%, q2 10%).
 DELETE FROM campanha_oferta_snapshot; DELETE FROM campanha_oferta_publico; DELETE FROM campanha_oferta_vitrine_ajustes;
 INSERT INTO products_master(id,sku_root) VALUES('aaaaaaaa-0000-4000-8000-000000000002','OUTRO');
 INSERT INTO product_color_photos VALUES('aaaaaaaa-0000-4000-8000-000000000002','geral','https://fotos.servidorbanana.com/outro.webp','https://fotos.servidorbanana.com/outro.jpg',NULL,1,now());
 UPDATE product_color_photos SET url_full='https://fotos.servidorbanana.com/prova.jpg' WHERE master_id='aaaaaaaa-0000-4000-8000-000000000001';
 INSERT INTO pos_products(id,store_id,name,sku,barcode,parent_sku,color,size,price,cost_price,stock,is_active) VALUES
   (q1,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','OUTRO 1','Q1','7891','OUTRO','Bege','36',100,40,3,true),
   (q2,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2','OUTRO 2','Q2','7892','OUTRO','Azul','36',100,40,3,true);
 INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho) VALUES
   (hoje,now(),p1,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,80,'lote_parado',2,true,'36'),
   (hoje,now(),p2,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,50,'lote_parado',1,true,'36'),
   (hoje,now(),p3,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,70,'excesso',1,true,'36'),
   (hoje,now(),q1,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,60,'lote_parado',1,true,'36'),
   (hoje,now(),q2,'1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2',100,90,'excesso',1,true,'36');
 UPDATE campanha_tamanho_rotinas SET ativa=false WHERE id<>rid; -- só a campanha da prova importa aqui

 INSERT INTO campanha_oferta_publico(campanha,event_id,tamanho,phone,phone_key,nome,classificacao,grupo,dispatch_id)
 VALUES('foto-1',ev,'36','5533988881111','3388881111','Ana','quente','envio',d) RETURNING id INTO m1;

 -- 1) Padrão é link: ninguém recebe foto e nada é reservado.
 IF (SELECT ao_aceitar FROM campanha_tamanho_rotinas WHERE id=rid) <> 'link' THEN RAISE EXCEPTION 'padrão não é link'; END IF;
 j := campanha_oferta_fotos_reservar(m1);
 IF j->>'modo' <> 'link' OR EXISTS(SELECT 1 FROM campanha_oferta_fotos) THEN RAISE EXCEPTION 'modo link reservou foto: %', j; END IF;
 IF (campanha_oferta_texto_pendente('5533988881111', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'texto reconhecido com a opção desligada'; END IF;

 -- 2) Só administrador muda a opção; limites respeitados.
 BEGIN PERFORM campanha_tamanho_aceite(rid,'fotos',3,30); RAISE EXCEPTION 'mudou sem administrador'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Apenas administradores.' THEN RAISE; END IF; END;
 PERFORM set_config('prova.uid', adm, false);
 BEGIN PERFORM campanha_tamanho_aceite(rid,'fotos',11,30); RAISE EXCEPTION 'aceitou 11 fotos'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'A quantidade%' THEN RAISE; END IF; END;
 BEGIN PERFORM campanha_tamanho_aceite(rid,'video',3,30); RAISE EXCEPTION 'aceitou modo inválido'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Escolha%' THEN RAISE; END IF; END;
 j := campanha_tamanho_aceite(rid,'fotos',3,30);
 IF j->>'ao_aceitar'<>'fotos' OR (j->>'fotos_qtd')::int<>3 OR (j->>'ativa')::boolean THEN RAISE EXCEPTION 'opção não gravada ou ligou a campanha: %', j; END IF;
 IF campanha_tamanho_painel()->0->>'ao_aceitar' IS NULL THEN RAISE EXCEPTION 'painel sem a opção'; END IF;
 PERFORM set_config('prova.uid', '', false);

 -- 2b) Prévia: só administrador; mesma escolha da reserva; não grava nada.
 BEGIN PERFORM campanha_tamanho_previa(rid,'36'); RAISE EXCEPTION 'prévia sem administrador'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'forbidden' THEN RAISE; END IF; END;
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_previa(rid,'36');
 BEGIN PERFORM campanha_tamanho_previa(rid,'99'); RAISE EXCEPTION 'prévia de número fora da campanha'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Número fora%' THEN RAISE; END IF; END;
 PERFORM set_config('prova.uid', '', false);
 IF jsonb_array_length(j->'fotos')<>3 OR (j->'fotos'->0->>'product_id')::uuid<>p2 OR (j->'fotos'->1->>'product_id')::uuid<>q1 OR (j->'fotos'->2->>'product_id')::uuid<>p3
    OR (j->'fotos'->0->>'preco_oferta')::numeric<>50 OR j->>'slug' IS NULL OR (j->>'produtos_com_foto')::int < 3 THEN RAISE EXCEPTION 'prévia diferente da reserva: %', j; END IF;
 IF (SELECT count(*) FROM campanha_oferta_fotos)<>0 OR (SELECT count(*) FROM campanha_oferta_publico WHERE fotos_at IS NOT NULL)<>0 THEN RAISE EXCEPTION 'prévia gravou alguma coisa'; END IF;
 IF has_function_privilege('anon','public.campanha_tamanho_previa(uuid, text)','EXECUTE') THEN RAISE EXCEPTION 'prévia aberta para anônimo'; END IF;

 -- 3) Reserva: 3 fotos, maior desconto primeiro e um modelo de cada antes de repetir (p2 50%, q1 40%, depois p3 30%).
 j := campanha_oferta_fotos_reservar(m1, 'texto');
 IF j->>'modo'<>'fotos' OR jsonb_array_length(j->'fotos')<>3 OR (j->'fotos'->0->>'product_id')::uuid<>p2 OR (j->'fotos'->1->>'product_id')::uuid<>q1
    OR (j->'fotos'->2->>'product_id')::uuid<>p3 OR (j->'fotos'->0->>'preco_cheio')::numeric<>100 OR (j->'fotos'->0->>'preco_oferta')::numeric<>50
    OR j->'fotos'->0->>'imagem' <> 'https://fotos.servidorbanana.com/prova.jpg' THEN RAISE EXCEPTION 'escolha das fotos errada: %', j; END IF;
 IF (SELECT count(*) FROM campanha_oferta_fotos WHERE member_id=m1 AND status='reservado')<>3
    OR (SELECT fotos_at IS NULL OR aceite_tipo IS NULL FROM campanha_oferta_publico WHERE id=m1) THEN RAISE EXCEPTION 'reserva não gravada antes do envio'; END IF;
 -- segunda resposta: não reserva de novo (cai no link)
 j := campanha_oferta_fotos_reservar(m1);
 IF j->>'modo'<>'link' OR (SELECT count(*) FROM campanha_oferta_fotos WHERE member_id=m1)<>3 THEN RAISE EXCEPTION 'reservou em dobro: %', j; END IF;

 -- 4) Conferência na hora: preço de agora; lote acabou = não envia.
 SELECT id INTO f FROM campanha_oferta_fotos WHERE member_id=m1 AND product_id=p2;
 UPDATE campanha_oferta_snapshot SET preco_com_desconto=55 WHERE product_id=p2;
 j := campanha_oferta_foto_conferir(f);
 IF NOT (j->>'ok')::boolean OR (j->>'preco_oferta')::numeric<>55 THEN RAISE EXCEPTION 'não usou o preço de agora: %', j; END IF;
 UPDATE campanha_oferta_fotos SET status='enviado', sent_at=now() WHERE id=f;
 IF (campanha_oferta_foto_conferir(f)->>'ok')::boolean THEN RAISE EXCEPTION 'foto já enviada passou de novo'; END IF;
 SELECT id INTO f FROM campanha_oferta_fotos WHERE member_id=m1 AND product_id=q1;
 UPDATE pos_products SET stock=0 WHERE id=q1;
 j := campanha_oferta_foto_conferir(f);
 IF (j->>'ok')::boolean OR j->>'reason'<>'sem_lote' OR (SELECT status FROM campanha_oferta_fotos WHERE id=f)<>'sem_lote' THEN RAISE EXCEPTION 'enviaria produto sem lote: %', j; END IF;
 UPDATE pos_products SET stock=3 WHERE id=q1;
 -- fechamento: o que ficou só reservado (envio interrompido) não é repetido nem contado
 n := campanha_oferta_fotos_fechar(m1);
 IF n<>1 OR (SELECT fotos_enviadas FROM campanha_oferta_publico WHERE id=m1)<>1
    OR (SELECT status FROM campanha_oferta_fotos WHERE member_id=m1 AND product_id=p3)<>'nao_enviado' THEN RAISE EXCEPTION 'fechamento errado: %', n; END IF;

 -- 5) Próxima campanha para a mesma cliente: o produto já enviado (p2) não volta antes de X dias; depois de X dias volta.
 INSERT INTO campanha_oferta_publico(campanha,event_id,tamanho,phone,phone_key,nome,classificacao,grupo,dispatch_id)
 VALUES('foto-2',ev,'36','5533988881111','3388881111','Ana','quente','envio',d) RETURNING id INTO m2;
 j := campanha_oferta_fotos_reservar(m2);
 IF j->>'modo'<>'fotos' OR j->'fotos' @> jsonb_build_array(jsonb_build_object('product_id',p2)) OR (j->'fotos'->0->>'product_id')::uuid<>q1
 THEN RAISE EXCEPTION 'repetiu produto para a mesma cliente: %', j; END IF;
 DELETE FROM campanha_oferta_fotos WHERE member_id=m2; UPDATE campanha_oferta_publico SET fotos_at=NULL WHERE id=m2;
 UPDATE campanha_oferta_fotos SET created_at=now()-interval '31 days' WHERE member_id=m1;
 j := campanha_oferta_fotos_reservar(m2);
 IF (j->'fotos'->0->>'product_id')::uuid<>p2 THEN RAISE EXCEPTION 'produto não voltou depois do intervalo: %', j; END IF;

 -- 6) Teste individual: funciona igual, só para o telefone de teste, e não entra na regra de repetição das clientes.
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_teste(rid, '33988882222', '36');
 PERFORM set_config('prova.uid', '', false);
 mt := (j->>'token')::uuid;
 IF NOT (campanha_oferta_texto_pendente('5533988882222', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'teste: texto não reconhecido'; END IF;
 IF (campanha_oferta_texto_pendente('5533988882222', '99999999-0000-4000-8000-000000000002')->>'ok')::boolean THEN RAISE EXCEPTION 'texto aceito em outra instância'; END IF;
 j := campanha_oferta_botao_claim('5533988882222', 'quero', 'wamid.teste1');
 IF j->>'action'<>'send_link' OR NOT (j->>'is_test')::boolean THEN RAISE EXCEPTION 'aceite do teste falhou: %', j; END IF;
 IF (campanha_oferta_texto_pendente('5533988882222', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'texto reconhecido duas vezes'; END IF;
 j := campanha_oferta_fotos_reservar(mt);
 IF j->>'modo'<>'fotos' OR jsonb_array_length(j->'fotos')<>3 OR (SELECT count(*) FROM campanha_oferta_fotos WHERE member_id=mt AND is_test)<>3 THEN RAISE EXCEPTION 'teste não reservou fotos: %', j; END IF;
 UPDATE campanha_oferta_fotos SET status='enviado' WHERE member_id=mt;
 INSERT INTO campanha_oferta_publico(campanha,event_id,tamanho,phone,phone_key,nome,classificacao,grupo,dispatch_id)
 VALUES('foto-3',ev,'36','5533988882222','3388882222','Dono','quente','envio',d) RETURNING id INTO m2;
 IF jsonb_array_length(campanha_oferta_fotos_reservar(m2)->'fotos')<>3 THEN RAISE EXCEPTION 'foto de teste bloqueou envio real'; END IF;

 -- 6b) Segundo teste no mesmo dia, mesmo telefone: recebe fotos de novo (o teste se comporta como cliente nova).
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_teste(rid, '33988882222', '36');
 PERFORM set_config('prova.uid', '', false);
 IF (j->>'token')::uuid <> mt OR (SELECT fotos_at IS NOT NULL OR fotos_enviadas<>0 FROM campanha_oferta_publico WHERE id=mt) THEN RAISE EXCEPTION 'teste repetido não zerou as fotos'; END IF;
 IF campanha_oferta_fotos_reservar(mt)->>'modo'<>'fotos' THEN RAISE EXCEPTION 'segundo teste não recebe fotos'; END IF;

 -- 7) Texto de cliente real: só com a mensagem da campanha enviada nas últimas 48h e sem resposta anterior.
 IF (campanha_oferta_texto_pendente('5533988881111', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'texto aceito sem envio comprovado'; END IF;
 INSERT INTO dispatch_recipients(phone,dispatch_id,tracking_code,status,sent_at) VALUES('5533988881111',d,'zzz999','delivered',now()-interval '50 hours');
 IF (campanha_oferta_texto_pendente('5533988881111', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'texto aceito depois de 48h'; END IF;
 UPDATE dispatch_recipients SET sent_at=now()-interval '2 hours' WHERE tracking_code='zzz999';
 IF NOT (campanha_oferta_texto_pendente('5533988881111', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'texto de cliente real não reconhecido'; END IF;
 UPDATE campanha_oferta_publico SET nao_quero_at=now() WHERE phone_key='3388881111';
 IF (campanha_oferta_texto_pendente('5533988881111', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'texto aceito de quem disse não'; END IF;

 -- 7b) Produto só com foto WEBP (a API oficial não aceita) não é escolhido nem enviado.
 UPDATE product_color_photos SET url_full='https://fotos.servidorbanana.com/outro.webp' WHERE master_id='aaaaaaaa-0000-4000-8000-000000000002';
 DELETE FROM campanha_oferta_fotos WHERE member_id=m2; UPDATE campanha_oferta_publico SET fotos_at=NULL WHERE id=m2;
 j := campanha_oferta_fotos_reservar(m2);
 IF j->'fotos' @> jsonb_build_array(jsonb_build_object('product_id',q1)) OR jsonb_array_length(j->'fotos')<>3 THEN RAISE EXCEPTION 'escolheu produto sem foto JPG: %', j; END IF;

 -- 7c) Foto de IA (só WEBP): sem cópia JPG fica de fora e a prévia pede a cópia; com a cópia guardada, entra com o link da cópia.
 UPDATE product_color_photos SET url_full='https://fotos.servidorbanana.com/f/68/6854A6BE9F56A4F4CD055D35DDC1EE92_g.webp' WHERE master_id='aaaaaaaa-0000-4000-8000-000000000002';
 IF campanha_oferta_foto_jpg(q1) IS NOT NULL THEN RAISE EXCEPTION 'foto de IA sem cópia foi aceita'; END IF;
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_previa(rid,'36');
 IF NOT j->'fotos_sem_copia' @> '["https://fotos.servidorbanana.com/f/68/6854A6BE9F56A4F4CD055D35DDC1EE92_g.webp"]'::jsonb OR j->'fotos' @> jsonb_build_array(jsonb_build_object('product_id',q1))
   THEN RAISE EXCEPTION 'prévia não pediu a cópia: %', j; END IF;
 INSERT INTO storage.objects VALUES('outro-balde','catalog-jpg/6854a6be9f56a4f4cd055d35ddc1ee92.jpg');
 IF campanha_oferta_foto_jpg(q1) IS NOT NULL THEN RAISE EXCEPTION 'aceitou cópia de outro lugar'; END IF;
 INSERT INTO storage.objects VALUES('whatsapp-media','catalog-jpg/6854a6be9f56a4f4cd055d35ddc1ee92.jpg');
 IF campanha_oferta_foto_jpg(q1) IS DISTINCT FROM 'https://tqxhcyuxgqbzqwoidpie.supabase.co/storage/v1/object/public/whatsapp-media/catalog-jpg/6854a6be9f56a4f4cd055d35ddc1ee92.jpg' THEN RAISE EXCEPTION 'cópia não usada: %', campanha_oferta_foto_jpg(q1); END IF;
 j := campanha_tamanho_previa(rid,'36');
 PERFORM set_config('prova.uid', '', false);
 IF jsonb_array_length(j->'fotos_sem_copia')<>0 OR NOT j->'fotos' @> jsonb_build_array(jsonb_build_object('product_id',q1)) THEN RAISE EXCEPTION 'prévia sem a foto de IA copiada: %', j; END IF;
 DELETE FROM campanha_oferta_fotos WHERE member_id=m2; UPDATE campanha_oferta_publico SET fotos_at=NULL WHERE id=m2;
 j := campanha_oferta_fotos_reservar(m2);
 IF NOT j->'fotos' @> jsonb_build_array(jsonb_build_object('product_id',q1,'imagem','https://tqxhcyuxgqbzqwoidpie.supabase.co/storage/v1/object/public/whatsapp-media/catalog-jpg/6854a6be9f56a4f4cd055d35ddc1ee92.jpg')) THEN RAISE EXCEPTION 'reserva sem a foto de IA: %', j; END IF;
 SELECT id INTO f FROM campanha_oferta_fotos WHERE member_id=m2 AND product_id=q1;
 IF campanha_oferta_foto_conferir(f)->>'imagem' NOT LIKE '%catalog-jpg/6854a6be%' THEN RAISE EXCEPTION 'conferência sem a cópia'; END IF;
 IF has_function_privilege('authenticated','public.campanha_oferta_foto_webp(uuid)','EXECUTE') OR has_function_privilege('authenticated','public.campanha_oferta_foto_jpg(uuid)','EXECUTE') THEN RAISE EXCEPTION 'função de foto aberta'; END IF;

 -- 8) Só o servidor chama as funções de envio.
 IF has_function_privilege('authenticated','public.campanha_oferta_fotos_reservar(uuid, text)','EXECUTE')
    OR has_function_privilege('authenticated','public.campanha_oferta_foto_conferir(uuid)','EXECUTE')
    OR has_function_privilege('authenticated','public.campanha_oferta_texto_pendente(text, uuid)','EXECUTE')
    OR has_function_privilege('authenticated','public.campanha_oferta_foto_jpg(uuid)','EXECUTE')
    OR has_function_privilege('anon','public.campanha_tamanho_aceite(uuid, text, integer, integer)','EXECUTE')
    OR has_table_privilege('anon','public.campanha_oferta_fotos','SELECT') OR has_table_privilege('authenticated','public.campanha_oferta_fotos','INSERT')
 THEN RAISE EXCEPTION 'permissão aberta demais'; END IF;
 RAISE NOTICE 'OK FOTOS: padrão link; só admin muda; escolha por desconto e modelo; reserva antes do envio e sem dobro; preço e lote conferidos na hora; não repete produto; teste isolado; texto só com envio recente; permissões fechadas';
END $$;

-- Mistura de tipos nas fotos (22/12/2026): no máximo 2 pares do mesmo tipo; completa com o que sobrar; posição manual primeiro.
DO $$ DECLARE loja uuid:='1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2'; adm text:='aaaaaaaa-1111-4000-8000-000000000001'; inst uuid:='99999999-0000-4000-8000-000000000001';
 rid uuid; ev uuid; j jsonb; mm uuid; ids text; x record; i integer := 0;
BEGIN
 IF campanha_oferta_tipo('Tênis Casual','X')<>'tenis' OR campanha_oferta_tipo('Tênis Esportivo','SANDALIA Y')<>'tenis' OR campanha_oferta_tipo('Rasteirinhas','X')<>'rasteira'
    OR campanha_oferta_tipo('Sandália Baixa','X')<>'sandalia' OR campanha_oferta_tipo('Sapatilha','X')<>'sapato' OR campanha_oferta_tipo('Sapato Social','X')<>'sapato'
    OR campanha_oferta_tipo(NULL,'7211.104 TAMANCO FEMININO MODARE MARINA - Caramelo 34')<>'tamanco' OR campanha_oferta_tipo('','43759258 -TENIS OLYMPIKUS CITRUS - 34 - Arenito')<>'tenis'
    OR campanha_oferta_tipo(NULL,'GO-277 TÊNIS CASUAL MASCULINO')<>'tenis' OR campanha_oferta_tipo(NULL,'MI603 BOTA MISSISSIPI ALANA - 34')<>'bota' OR campanha_oferta_tipo(NULL,NULL)<>'outros'
   THEN RAISE EXCEPTION 'tipo do produto errado'; END IF;

 SELECT id, event_id INTO rid, ev FROM campanha_tamanho_rotinas WHERE nome='Prova';
 DELETE FROM campanha_oferta_fotos; DELETE FROM campanha_oferta_snapshot; DELETE FROM campanha_oferta_publico; DELETE FROM campanha_oferta_vitrine_ajustes;
 UPDATE campanha_tamanho_rotinas SET ao_aceitar='fotos', fotos_qtd=6 WHERE id=rid;
 -- 4 tênis (60/55/50/45%), 2 sandálias (40/35%), 1 bota (30%) e 1 tamanco sem categoria (25%), cada um de um modelo.
 FOR x IN SELECT * FROM (VALUES ('T60','Tênis Casual','TENIS A',40),('T55','Tênis Esportivo','TENIS B',45),('T50','Tênis Casual','TENIS C',50),('T45','Tênis Casual','TENIS D',55),
     ('S40','Sandália Baixa','SANDALIA A',60),('S35','Sandália','SANDALIA B',65),('B30','Bota','BOTA A',70),('M25',NULL,'7211.104 TAMANCO FEMININO MODARE MARINA - Caramelo 36',75)) v(cod,cat,nome,preco) LOOP
   i := i + 1;
   INSERT INTO products_master(id,sku_root) VALUES(('bbbbbbbb-0000-4000-8000-00000000000'||i)::uuid,'MIX'||x.cod);
   INSERT INTO product_color_photos VALUES(('bbbbbbbb-0000-4000-8000-00000000000'||i)::uuid,'geral','https://fotos.servidorbanana.com/'||x.cod||'.webp','https://fotos.servidorbanana.com/'||x.cod||'.jpg',NULL,1,now());
   INSERT INTO pos_products(id,store_id,name,sku,barcode,parent_sku,color,size,price,cost_price,stock,is_active,category)
     VALUES(('cccccccc-0000-4000-8000-00000000000'||i)::uuid,loja,x.nome,x.cod,x.cod,'MIX'||x.cod,'Caramelo','36',100,20,3,true,x.cat);
   INSERT INTO campanha_oferta_snapshot(snapshot_date,lido_em,product_id,store_id,preco_cheio,preco_com_desconto,regra_aplicada,pares_em_oferta,tem_foto,tamanho)
     VALUES(current_date,now(),('cccccccc-0000-4000-8000-00000000000'||i)::uuid,loja,100,x.preco,'lote_parado',2,true,'36');
 END LOOP;
 INSERT INTO campanha_oferta_publico(campanha,event_id,tamanho,phone,phone_key,nome,classificacao,grupo,dispatch_id)
 VALUES('mix-1',ev,'36','5533988883333','3388883333','Bia','quente','envio',gen_random_uuid()) RETURNING id INTO mm;

 -- a) 6 fotos: só 2 tênis (os de maior desconto), o resto de outros tipos, na ordem de maior desconto.
 j := campanha_oferta_fotos_reservar(mm);
 SELECT string_agg((SELECT sku FROM pos_products WHERE id=(e->>'product_id')::uuid), ',' ORDER BY o) INTO ids FROM jsonb_array_elements(j->'fotos') WITH ORDINALITY t(e,o);
 IF ids IS DISTINCT FROM 'T60,T55,S40,S35,B30,M25' THEN RAISE EXCEPTION 'mistura errada: %', ids; END IF;
 -- prévia mostra a mesma escolha
 PERFORM set_config('prova.uid', adm, false);
 j := campanha_tamanho_previa(rid,'36');
 PERFORM set_config('prova.uid', '', false);
 SELECT string_agg((SELECT sku FROM pos_products WHERE id=(e->>'product_id')::uuid), ',' ORDER BY o) INTO ids FROM jsonb_array_elements(j->'fotos') WITH ORDINALITY t(e,o);
 IF ids IS DISTINCT FROM 'T60,T55,S40,S35,B30,M25' THEN RAISE EXCEPTION 'prévia diferente da reserva: %', ids; END IF;

 -- b) Sem tipos suficientes para 8 fotos: completa com os tênis que sobraram, no fim.
 DELETE FROM campanha_oferta_fotos; UPDATE campanha_oferta_publico SET fotos_at=NULL WHERE id=mm; UPDATE campanha_tamanho_rotinas SET fotos_qtd=8 WHERE id=rid;
 j := campanha_oferta_fotos_reservar(mm);
 SELECT string_agg((SELECT sku FROM pos_products WHERE id=(e->>'product_id')::uuid), ',' ORDER BY o) INTO ids FROM jsonb_array_elements(j->'fotos') WITH ORDINALITY t(e,o);
 IF ids IS DISTINCT FROM 'T60,T55,S40,S35,B30,M25,T50,T45' THEN RAISE EXCEPTION 'não completou com o que sobrou: %', ids; END IF;

 -- c) Posição manual vem primeiro (o tênis de menor desconto, posto na frente pela equipe, toma a vaga de um tênis).
 DELETE FROM campanha_oferta_fotos; UPDATE campanha_oferta_publico SET fotos_at=NULL WHERE id=mm; UPDATE campanha_tamanho_rotinas SET fotos_qtd=4 WHERE id=rid;
 INSERT INTO campanha_oferta_vitrine_ajustes(event_id,product_id,position) VALUES(ev,(SELECT id FROM pos_products WHERE sku='T45'),1);
 j := campanha_oferta_fotos_reservar(mm);
 SELECT string_agg((SELECT sku FROM pos_products WHERE id=(e->>'product_id')::uuid), ',' ORDER BY o) INTO ids FROM jsonb_array_elements(j->'fotos') WITH ORDINALITY t(e,o);
 IF ids IS DISTINCT FROM 'T45,T60,S40,S35' THEN RAISE EXCEPTION 'posição manual ignorada: %', ids; END IF;

 -- d) A vitrine "ver todos" continua mostrando tudo (os 4 tênis inclusive).
 IF (SELECT count(*) FROM campanha_vitrine_itens(ev,'36',200,0))<>8 THEN RAISE EXCEPTION 'vitrine mudou'; END IF;

 -- e) Quem já aceitou e responde de novo ("EU QUERO" na foto) não tem campanha pendente: fica para a equipe.
 UPDATE campanha_oferta_publico SET quero_at=now() WHERE id=mm;
 IF (campanha_oferta_texto_pendente('5533988883333', inst)->>'ok')::boolean THEN RAISE EXCEPTION 'resposta depois do aceite reconhecida como novo aceite'; END IF;
 IF has_function_privilege('authenticated','public.campanha_oferta_tipo(text, text)','EXECUTE') OR has_function_privilege('anon','public.campanha_oferta_tipo(text, text)','EXECUTE') THEN RAISE EXCEPTION 'função de tipo aberta'; END IF;
 RAISE NOTICE 'OK MISTURA: tipo pela categoria ou pelo nome; máximo 2 por tipo; completa com o que sobrar; posição manual primeiro; vitrine intacta; resposta após aceite fica com a equipe';
END $$;
