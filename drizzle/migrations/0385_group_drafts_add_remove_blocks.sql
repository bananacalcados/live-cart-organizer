CREATE OR REPLACE FUNCTION public.add_group_draft_block(p_owner_ids uuid[], p_block jsonb)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_type text := p_block->>'message_type'; v_order int; o record; v_prefix text; v_n int := 0; v_ids uuid[];
BEGIN
  IF NOT public._can_review_group_drafts() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF v_type IS NULL OR NOT (v_type = ANY(ARRAY['text','image','video','audio','document','poll','contact'])) THEN RAISE EXCEPTION 'invalid_type'; END IF;
  IF v_type='text' AND btrim(coalesce(p_block->>'message_content',''))='' THEN RAISE EXCEPTION 'empty_text'; END IF;
  IF v_type='poll' AND (jsonb_typeof(p_block->'poll_options')<>'array' OR jsonb_array_length(p_block->'poll_options')<2) THEN RAISE EXCEPTION 'poll_needs_2_options'; END IF;
  IF v_type='contact' AND btrim(coalesce(p_block->>'contact_phone',''))='' THEN RAISE EXCEPTION 'missing_contact_phone'; END IF;
  v_ids := coalesce(p_owner_ids[1:200],'{}');
  -- mesma posição em todas as cópias, para o sync_key casar
  SELECT coalesce(max(coalesce(b.block_order,0)),0)+1 INTO v_order
  FROM group_campaign_scheduled_messages a JOIN group_campaign_scheduled_messages b
    ON (a.message_group_id IS NOT NULL AND b.message_group_id=a.message_group_id) OR b.id=a.id
  WHERE a.id = ANY(v_ids);
  FOR o IN SELECT * FROM group_campaign_scheduled_messages m WHERE m.id = ANY(v_ids) AND m.status='draft' AND coalesce(m.block_order,0)=0 ORDER BY m.id FOR UPDATE LOOP
    v_prefix := coalesce(nullif(split_part(o.sync_key,':',1),''), o.id::text);
    IF o.message_group_id IS NULL THEN
      UPDATE group_campaign_scheduled_messages SET message_group_id=gen_random_uuid(), block_order=0 WHERE id=o.id RETURNING message_group_id INTO o.message_group_id;
    END IF;
    UPDATE group_campaign_scheduled_messages m SET sync_key = v_prefix||':'||coalesce(m.block_order,0)
     WHERE m.message_group_id=o.message_group_id AND m.sync_key IS NULL AND m.status IN ('draft','grouped');
    INSERT INTO group_campaign_scheduled_messages(campaign_id, message_type, message_content, media_url, poll_options, poll_max_options,
      scheduled_at, status, send_speed, mention_all, whatsapp_number_id, message_group_id, block_order, disable_link_preview,
      contact_name, contact_phone, created_by, draft_batch, group_instance_overrides, sync_key)
    VALUES (o.campaign_id, v_type, nullif(p_block->>'message_content',''), nullif(p_block->>'media_url',''),
      CASE WHEN v_type='poll' THEN p_block->'poll_options' END, coalesce((p_block->>'poll_max_options')::int,1),
      o.scheduled_at, 'grouped', o.send_speed, coalesce((p_block->>'mention_all')::boolean,false), o.whatsapp_number_id,
      o.message_group_id, v_order, coalesce((p_block->>'disable_link_preview')::boolean,false),
      nullif(p_block->>'contact_name',''), nullif(p_block->>'contact_phone',''), o.created_by, o.draft_batch,
      o.group_instance_overrides, v_prefix||':'||v_order);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

CREATE OR REPLACE FUNCTION public.remove_group_draft_block(p_block_id uuid, p_owner_ids uuid[])
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE b record; v_n int;
BEGIN
  IF NOT public._can_review_group_drafts() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO b FROM group_campaign_scheduled_messages WHERE id=p_block_id;
  IF NOT FOUND OR coalesce(b.block_order,0)=0 THEN RAISE EXCEPTION 'cannot_remove_first_block'; END IF;
  DELETE FROM group_campaign_scheduled_messages m
   WHERE m.status='grouped' AND m.sent_at IS NULL AND coalesce(m.block_order,0)>0
     AND (m.id=p_block_id OR (b.sync_key IS NOT NULL AND m.sync_key=b.sync_key))
     AND EXISTS (SELECT 1 FROM group_campaign_scheduled_messages o
                 WHERE o.message_group_id=m.message_group_id AND coalesce(o.block_order,0)=0
                   AND o.status='draft' AND (o.id = ANY(coalesce(p_owner_ids,'{}')) OR m.id=p_block_id));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

REVOKE ALL ON FUNCTION public.add_group_draft_block(uuid[], jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_group_draft_block(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_group_draft_block(uuid[], jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_group_draft_block(uuid, uuid[]) TO authenticated;