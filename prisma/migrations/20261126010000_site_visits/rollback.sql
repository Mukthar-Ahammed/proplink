-- Rollback for 20261126010000_site_visits (ADR-084). Drops site visits and
-- their settings; agents then see addresses only through the OD-37
-- grandfathered proposals and their mandates.
DROP TRIGGER IF EXISTS site_visits_guard ON public.site_visits;
DROP FUNCTION IF EXISTS public.proplink_site_visit_guard();
DROP TABLE IF EXISTS public.site_visit_settings;
DROP TABLE IF EXISTS public.site_visits;
DROP TYPE IF EXISTS public."SiteVisitStatus";
