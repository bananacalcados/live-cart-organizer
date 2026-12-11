-- Prova do Item 1 (2026-12-11): caminho direto (emulação fiel do ramo statuses do webhook) x fila+lote.
-- Tudo em subtransações desfeitas; só o resultado da comparação fica em _perf_equiv_check.
CREATE OR REPLACE FUNCTION public._proof_i1_direct(w text, st text, ecode text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE cur text; n int; rk jsonb := '{"failed":0,"sent":1,"delivered":2,"read":3}'; emsg text; ce record; mapped text;
BEGIN
  SELECT count(*), min(status) INTO n, cur FROM whatsapp_messages WHERE message_id = w;
  IF n <> 1 THEN RETURN; END IF;  -- maybeSingle: sem linha (ou várias) => nada
  IF coalesce((rk->>st)::int,-1) > coalesce((rk->>cur)::int,-1) OR st = 'failed' THEN
    IF st = 'failed' THEN emsg := 'Erro ('||ecode||'): x';
      UPDATE whatsapp_messages SET status = st, error_code = ecode, error_message = emsg WHERE message_id = w;
    ELSE UPDATE whatsapp_messages SET status = st WHERE message_id = w; END IF;
    IF st IN ('delivered','read','failed') THEN
      UPDATE dispatch_recipients SET status = st WHERE message_wamid = w AND status = ANY(
        CASE st WHEN 'read' THEN ARRAY['pending','queued','leased','sent','delivered']
                WHEN 'delivered' THEN ARRAY['pending','queued','leased','sent']
                ELSE ARRAY['pending','queued','leased','sent','delivered','read'] END);
      SELECT count(*) INTO n FROM campanha_envios WHERE message_wamid = w;
      IF n = 1 AND st <> 'failed' THEN
        SELECT * INTO ce FROM campanha_envios WHERE message_wamid = w;
        mapped := CASE st WHEN 'read' THEN 'lido' ELSE 'entregue' END;
        IF (CASE mapped WHEN 'lido' THEN 3 ELSE 2 END) > coalesce(CASE ce.status WHEN 'enviado' THEN 1 WHEN 'entregue' THEN 2 WHEN 'lido' THEN 3 END,0) THEN
          UPDATE campanha_envios SET status = mapped WHERE id = ce.id; END IF;
      END IF;
    END IF;
  END IF;
END $f$;

CREATE OR REPLACE FUNCTION public._proof_i1_setup(p_with_c boolean) RETURNS void
LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE num uuid := (SELECT id FROM whatsapp_numbers WHERE provider='meta' AND is_active ORDER BY id LIMIT 1);
  dh uuid := md5('proof_i1_dh')::uuid; ca uuid := md5('proof_i1_ca')::uuid; r record;
BEGIN
  INSERT INTO dispatch_history(id, template_name, status, whatsapp_number_id, sent_count, failed_count) VALUES (dh,'proof_item1','completed',num,6,0);
  INSERT INTO campanhas_auto(id, nome, tipo_comunicacao, ativa) VALUES (ca,'proof_item1','pesquisa',false);
  FOR r IN SELECT * FROM (VALUES
     ('proofA','000000000071','sent',1),('proofB_old','000000000072','sent',10),('proofB_new','000000000072','sent',1),
     ('proofD','000000000073','sent',1),('proofF','000000000074','sent',1),('proofG','000000000075','failed',1),
     ('proofC','000000000076','sent',1)) v(w,ph,st,mins)
  LOOP
    IF r.w <> 'proofC' OR p_with_c THEN
      INSERT INTO whatsapp_messages(id, phone, message, direction, is_mass_dispatch, whatsapp_number_id, message_id, status, created_at, source)
      VALUES (md5(r.w)::uuid, r.ph, 'proof '||r.w, 'outgoing', true, num, r.w, r.st, now() - make_interval(mins => r.mins), 'dispatch');
    END IF;
    IF r.w <> 'proofB_old' THEN  -- mesmo telefone num disparo só tem 1 destinatário
      INSERT INTO dispatch_recipients(dispatch_id, phone, message_wamid, status) VALUES (dh, r.ph, r.w, CASE WHEN r.st='failed' THEN 'failed' ELSE 'sent' END);
    END IF;
  END LOOP;
  -- conversa 71 tem atendimento anterior (nm_*), para provar que nm_* fica intacto
  INSERT INTO whatsapp_messages(id, phone, message, direction, is_mass_dispatch, whatsapp_number_id, message_id, status, created_at)
  VALUES (md5('proofAtend')::uuid,'000000000071','proof atendimento','outgoing',false,num,'proofAtend','read',now()-interval '20 minutes');
  INSERT INTO campanha_envios(campanha_id, status, message_wamid, envios_realizados) VALUES (ca,'enviado','proofF',1);
END $f$;

CREATE OR REPLACE FUNCTION public._proof_i1_snap() RETURNS jsonb LANGUAGE sql SET search_path TO 'public' AS $f$
  SELECT jsonb_build_object(
   'm',(SELECT jsonb_agg(jsonb_build_array(message_id,status,error_code,error_message) ORDER BY message_id) FROM whatsapp_messages WHERE phone LIKE '00000000007%'),
   'r',(SELECT jsonb_agg(jsonb_build_array(message_wamid,status) ORDER BY message_wamid) FROM dispatch_recipients WHERE dispatch_id = md5('proof_i1_dh')::uuid),
   'ce',(SELECT jsonb_agg(jsonb_build_array(message_wamid,status,tentativas) ORDER BY message_wamid) FROM campanha_envios WHERE campanha_id = md5('proof_i1_ca')::uuid),
   'c',(SELECT jsonb_agg(jsonb_build_array(phone,instance_key,last_message_id,last_message,last_status,last_direction,last_is_mass_dispatch,nm_last_message_id,nm_last_status,unread_count) ORDER BY phone,instance_key) FROM whatsapp_conversations WHERE phone LIKE '00000000007%'),
   'h',(SELECT jsonb_build_array(sent_count,failed_count) FROM dispatch_history WHERE id = md5('proof_i1_dh')::uuid));
$f$;

DO $do$
DECLARE seq text[][] := ARRAY[
  ['proofA','read',NULL],['proofB_old','delivered',NULL],['proofF','delivered',NULL],['proofA','sent',NULL],
  ['proofD','delivered',NULL],['proofB_new','sent',NULL],['proofG','delivered',NULL],['proofF','read',NULL],
  ['proofA','delivered',NULL],['proofB_old','read',NULL],['proofD','failed','131026'],['proofB_new','sent',NULL],
  ['proofF','delivered',NULL]];
  i int; s_direct jsonb; s_batch jsonb; t0 timestamptz; ms_d numeric; ms_b numeric; res jsonb; s_c1 jsonb; s_c2 jsonb; exp_res jsonb; left_q int;
BEGIN
  -- 1) caminho direto
  BEGIN
    PERFORM _proof_i1_setup(false); t0 := clock_timestamp();
    FOR i IN 1..array_length(seq,1) LOOP PERFORM _proof_i1_direct(seq[i][1], seq[i][2], seq[i][3]); END LOOP;
    ms_d := extract(epoch from clock_timestamp()-t0)*1000; s_direct := _proof_i1_snap();
    RAISE EXCEPTION 'rollback';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  -- 2) fila + lote (failed: descarrega a fila daquele wamid e segue pelo caminho direto, como o webhook fará)
  BEGIN
    PERFORM _proof_i1_setup(false); t0 := clock_timestamp();
    FOR i IN 1..array_length(seq,1) LOOP
      IF seq[i][2] = 'failed' THEN PERFORM wa_status_queue_apply(5000, ARRAY[seq[i][1]]); PERFORM _proof_i1_direct(seq[i][1], seq[i][2], seq[i][3]);
      ELSE INSERT INTO wa_status_queue(wamid,status) VALUES (seq[i][1], seq[i][2]); END IF;
    END LOOP;
    res := wa_status_queue_apply();
    ms_b := extract(epoch from clock_timestamp()-t0)*1000; s_batch := _proof_i1_snap();
    SELECT count(*) INTO left_q FROM wa_status_queue WHERE wamid LIKE 'proof%';
    RAISE EXCEPTION 'rollback';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  INSERT INTO _perf_equiv_check(checked_at,label,rows_old,rows_new,old_minus_new,new_minus_old,ms_old,ms_new,note)
  VALUES (now(),'item1_lote_misto', jsonb_array_length(s_direct->'m'), jsonb_array_length(s_batch->'m'),
    CASE WHEN s_direct = s_batch THEN 0 ELSE 1 END, left_q, ms_d, ms_b,
    'apply='||res::text||' | direct='||s_direct::text||' | batch='||s_batch::text);

  -- 3) status antes da mensagem existir (proofC): espera na fila e aplica quando a mensagem chega; e expiração
  BEGIN
    PERFORM _proof_i1_setup(false);
    INSERT INTO wa_status_queue(wamid,status) VALUES ('proofC','sent'),('proofC','delivered');
    res := wa_status_queue_apply();
    INSERT INTO whatsapp_messages(id, phone, message, direction, is_mass_dispatch, whatsapp_number_id, message_id, status, created_at, source)
    VALUES (md5('proofC')::uuid,'000000000076','proof proofC','outgoing',true,(SELECT whatsapp_number_id FROM dispatch_history WHERE id=md5('proof_i1_dh')::uuid),'proofC','sent',now(),'dispatch');
    res := jsonb_build_object('1a_rodada',res,'2a_rodada',wa_status_queue_apply());
    INSERT INTO wa_status_queue(wamid,status,received_at) VALUES ('proofX_sem_msg','delivered',now()-interval '11 minutes');
    exp_res := wa_status_queue_apply();
    s_c1 := (SELECT jsonb_build_array(m.status, r.status) FROM whatsapp_messages m JOIN dispatch_recipients r ON r.message_wamid=m.message_id WHERE m.message_id='proofC');
    SELECT count(*) INTO left_q FROM wa_status_queue WHERE wamid LIKE 'proof%';
    RAISE EXCEPTION 'rollback';
  EXCEPTION WHEN raise_exception THEN NULL; END;
  INSERT INTO _perf_equiv_check(checked_at,label,rows_old,rows_new,old_minus_new,new_minus_old,note)
  VALUES (now(),'item1_status_antes_da_msg',NULL,NULL,CASE WHEN s_c1 = '["delivered","delivered"]' THEN 0 ELSE 1 END,left_q,
    'final(msg,recip)='||coalesce(s_c1::text,'null')||' | '||res::text||' | expiracao='||exp_res::text);
END $do$;

DROP FUNCTION public._proof_i1_direct(text,text,text);
DROP FUNCTION public._proof_i1_setup(boolean);
DROP FUNCTION public._proof_i1_snap();
