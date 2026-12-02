DROP TRIGGER IF EXISTS trg_guard_pos_sale_item_box_scan ON public.pos_sale_items;
CREATE TRIGGER trg_guard_pos_sale_item_box_scan BEFORE UPDATE OF expedition_completed_qty, expedition_legacy_completed_qty ON public.pos_sale_items
FOR EACH ROW WHEN (coalesce(NEW.expedition_completed_qty,0) > coalesce(OLD.expedition_completed_qty,0) OR coalesce(NEW.expedition_legacy_completed_qty,0) > coalesce(OLD.expedition_legacy_completed_qty,0))
EXECUTE FUNCTION public.guard_pos_sale_item_box_scan();
DROP TRIGGER IF EXISTS trg_guard_pos_sale_box_scan ON public.pos_sales;
CREATE TRIGGER trg_guard_pos_sale_box_scan BEFORE UPDATE OF expedition_stage, expedition_stock_missing ON public.pos_sales
FOR EACH ROW WHEN ((NEW.expedition_stage = 'concluido' AND OLD.expedition_stage IS DISTINCT FROM 'concluido') OR (OLD.expedition_stock_missing AND NOT NEW.expedition_stock_missing))
EXECUTE FUNCTION public.guard_pos_sale_box_scan();
