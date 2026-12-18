-- Expedição: a soma das etapas de um item (conferência + aguardando + concluído) nunca passa da quantidade do pedido.
-- Fecha as gravações diretas das telas de separação (lê-soma-grava no navegador), que duplicavam o par em
-- dois cliques/duas pessoas. Só barra AUMENTO acima da quantidade: correções para baixo continuam passando.
CREATE OR REPLACE FUNCTION public.guard_pos_sale_item_stage_qty()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_new numeric; v_old numeric;
BEGIN
  v_new := coalesce(NEW.expedition_conference_qty,0) + coalesce(NEW.expedition_waiting_qty,0) + coalesce(NEW.expedition_completed_qty,0);
  v_old := coalesce(OLD.expedition_conference_qty,0) + coalesce(OLD.expedition_waiting_qty,0) + coalesce(OLD.expedition_completed_qty,0);
  IF v_new > coalesce(NEW.quantity,0) AND v_new > v_old THEN
    RAISE EXCEPTION 'Esse produto já foi movido por outra pessoa. Atualize a tela da Expedição.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_pos_sale_item_stage_qty() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_guard_pos_sale_item_stage_qty ON public.pos_sale_items;
CREATE TRIGGER trg_guard_pos_sale_item_stage_qty
BEFORE UPDATE OF expedition_conference_qty, expedition_waiting_qty, expedition_completed_qty ON public.pos_sale_items
FOR EACH ROW
WHEN (coalesce(NEW.expedition_conference_qty,0) + coalesce(NEW.expedition_waiting_qty,0) + coalesce(NEW.expedition_completed_qty,0) > coalesce(NEW.quantity,0))
EXECUTE FUNCTION public.guard_pos_sale_item_stage_qty();