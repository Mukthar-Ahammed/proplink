-- Rollback for 20261207000000_platform_settings_and_scoring (ADR-091). Drops
-- the settings history and every stored scoring run and appeal; settings
-- return to the built-in defaults.
DROP TABLE IF EXISTS public.scoring_appeals;
DROP TABLE IF EXISTS public.scoring_runs;
DROP TABLE IF EXISTS public.platform_settings_versions;
DROP FUNCTION IF EXISTS public.proplink_scoring_run_guard();
DROP FUNCTION IF EXISTS public.proplink_append_only_guard();
DROP TYPE IF EXISTS public."ScoringAppealStatus";
DROP TYPE IF EXISTS public."ScoringCompetition";
