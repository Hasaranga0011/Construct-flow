-- Half-day pay: a worker who completes fewer than the full-day hours
-- (default 7, PAYROLL_FULL_DAY_HOURS) is paid half a day, so a slip can
-- hold 2.5 days. salary_slips.total_days was INTEGER.
BEGIN;
ALTER TABLE public.salary_slips
  ALTER COLUMN total_days TYPE numeric(6,1) USING total_days::numeric(6,1);
ALTER TABLE public.salary_slips ALTER COLUMN total_days SET DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'salary_slips_total_days_half_steps') THEN
    ALTER TABLE public.salary_slips ADD CONSTRAINT salary_slips_total_days_half_steps
      CHECK (total_days IS NULL OR (total_days >= 0 AND total_days * 2 = trunc(total_days * 2)));
  END IF;
END $$;
COMMIT;
