-- Mark old test projects with the is_test flag (December 2026).
-- Insights, delay risk and the weekly delay alert now leave out test data by the is_test flag only,
-- not by words in the project name (a real project may be called "... Demo House" or "... Sample Road").
-- This marks the existing archived/cancelled/completed projects whose names show they were tests,
-- so they stay out of the figures. Active projects are not changed. Safe to run again.
UPDATE public.projects
SET is_test = true
WHERE is_test IS NOT TRUE
  AND lower(coalesce(status,'')) IN ('archived','cancelled','canceled','completed')
  AND lower(coalesce(name,'')) ~ '(test|demo|sample|qa)';

-- Check: projects still counted in insights (is_test = false)
-- SELECT name, status, is_test FROM public.projects WHERE is_test IS NOT TRUE ORDER BY status, name;
