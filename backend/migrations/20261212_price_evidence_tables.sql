-- Shared tables for cost-estimator price evidence (December 2026).
-- The backend already writes supplier-confirmed PO prices and imported CIDA indices to these
-- tables, but they did not exist in Supabase, so the data was kept only in the local SQLite file
-- of the machine running the backend (log: "Could not find the table 'public.material_prices'").
-- Only the backend (service role) reads and writes them; app users have no direct access.
-- Safe to run again.
BEGIN;

CREATE TABLE IF NOT EXISTS public.material_prices (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  material text NOT NULL,
  unit text NOT NULL DEFAULT 'unit',
  unit_price numeric NOT NULL CHECK (unit_price > 0),
  supplier_name text,
  district text,
  order_date date NOT NULL,
  purchase_order_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS material_prices_material_date ON public.material_prices(material, order_date);

CREATE TABLE IF NOT EXISTS public.price_indices (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  material_group text NOT NULL,
  month text NOT NULL,                      -- YYYY-MM
  index_value numeric NOT NULL CHECK (index_value > 0),
  base_year integer NOT NULL DEFAULT 2020,
  source text DEFAULT 'CIDA Bulletin of Construction Statistics',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (material_group, month)
);

ALTER TABLE public.material_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_indices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.material_prices, public.price_indices FROM anon, authenticated;
GRANT ALL ON public.material_prices, public.price_indices TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
