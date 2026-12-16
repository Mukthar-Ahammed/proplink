-- Rollback for 20261207010000_agent_competitions (ADR-092). Drops rounds and
-- shortlists and the two proposal columns; proposals and visits return to
-- the earlier visit-first rules.
DROP TRIGGER IF EXISTS agent_shortlist_entries_guard ON public.agent_shortlist_entries;
DROP FUNCTION IF EXISTS public.proplink_agent_shortlist_guard();
DROP TABLE IF EXISTS public.agent_shortlist_entries;
ALTER TABLE public.agent_proposals
  DROP CONSTRAINT IF EXISTS agent_proposals_timeline,
  DROP CONSTRAINT IF EXISTS "agent_proposals_competitionId_fkey",
  DROP COLUMN IF EXISTS "competitionId",
  DROP COLUMN IF EXISTS "timelineWeeks";
DROP TABLE IF EXISTS public.agent_competitions;
DROP TYPE IF EXISTS public."AgentCompetitionStatus";
