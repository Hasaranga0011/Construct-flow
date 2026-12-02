-- Keep materials.last_updated current whenever stock or the reorder level changes
-- (receipts, site report usage, reorder recalculation). Safe to run again.
BEGIN;
ALTER TABLE public.materials ADD COLUMN IF NOT EXISTS last_updated timestamptz DEFAULT now();

CREATE OR REPLACE FUNCTION public.touch_material_last_updated() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF NEW.current_stock IS DISTINCT FROM OLD.current_stock
     OR NEW.minimum_threshold IS DISTINCT FROM OLD.minimum_threshold THEN
    NEW.last_updated := now();
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS touch_material_last_updated ON public.materials;
CREATE TRIGGER touch_material_last_updated BEFORE UPDATE ON public.materials
FOR EACH ROW EXECUTE FUNCTION public.touch_material_last_updated();
COMMIT;
