-- Developer Brief v3.0, phase V3-0: Admin-managed platform settings and the
-- record of every scoring run (ADR-091). Additive.

CREATE TABLE public.platform_settings_versions (
    "version" SERIAL NOT NULL,
    "settings" JSONB NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,
    CONSTRAINT "platform_settings_versions_pkey" PRIMARY KEY ("version")
);

CREATE TYPE public."ScoringCompetition" AS ENUM ('AGENT', 'LEAD_INVESTOR', 'SOLICITOR', 'CO_INVESTOR');
CREATE TYPE public."ScoringAppealStatus" AS ENUM ('OPEN', 'UPHELD', 'REJECTED');

CREATE TABLE public.scoring_runs (
    "id" UUID NOT NULL,
    "competition" public."ScoringCompetition" NOT NULL,
    "contextId" TEXT NOT NULL,
    "settingsVersion" INTEGER NOT NULL,
    "weights" JSONB NOT NULL,
    "entries" JSONB NOT NULL,
    "results" JSONB NOT NULL,
    "winnerEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "overrideWinnerEntryId" TEXT,
    "overrideReason" TEXT,
    "overriddenBy" UUID,
    "overriddenAt" TIMESTAMP(3),
    CONSTRAINT "scoring_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT scoring_runs_override_complete CHECK (
      ("overrideWinnerEntryId" IS NULL AND "overrideReason" IS NULL
        AND "overriddenBy" IS NULL AND "overriddenAt" IS NULL)
      OR ("overrideWinnerEntryId" IS NOT NULL AND "overrideReason" IS NOT NULL
        AND "overriddenBy" IS NOT NULL AND "overriddenAt" IS NOT NULL)
    )
);
CREATE INDEX "scoring_runs_context" ON public.scoring_runs ("competition", "contextId", "createdAt");

CREATE TABLE public.scoring_appeals (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "appellantId" UUID NOT NULL,
    "entryId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" public."ScoringAppealStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    CONSTRAINT "scoring_appeals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scoring_appeals_runId_fkey" FOREIGN KEY ("runId")
      REFERENCES public.scoring_runs ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "scoring_appeals_one_per_member" ON public.scoring_appeals ("runId", "appellantId");
CREATE INDEX "scoring_appeals_open" ON public.scoring_appeals ("status", "createdAt");

-- Settings history and scoring runs are evidence: enforced below the
-- application as well.
CREATE OR REPLACE FUNCTION public.proplink_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_append_only_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER platform_settings_versions_append_only
  BEFORE UPDATE OR DELETE ON public.platform_settings_versions
  FOR EACH ROW EXECUTE FUNCTION public.proplink_append_only_guard();

CREATE TRIGGER scoring_runs_no_delete
  BEFORE DELETE ON public.scoring_runs
  FOR EACH ROW EXECUTE FUNCTION public.proplink_append_only_guard();

CREATE OR REPLACE FUNCTION public.proplink_scoring_run_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW."id" <> OLD."id" OR NEW."competition" <> OLD."competition"
     OR NEW."contextId" <> OLD."contextId" OR NEW."settingsVersion" <> OLD."settingsVersion"
     OR NEW."weights" <> OLD."weights" OR NEW."entries" <> OLD."entries"
     OR NEW."results" <> OLD."results"
     OR NEW."winnerEntryId" IS DISTINCT FROM OLD."winnerEntryId"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A scoring run cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."overriddenAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A scoring run can be overridden once' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.profiles p WHERE p.id = NEW."overriddenBy" AND p.role = 'ADMIN'
     ) THEN
    RAISE EXCEPTION 'Only an Admin overrides a scoring run' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_scoring_run_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER scoring_runs_guard
  BEFORE UPDATE ON public.scoring_runs
  FOR EACH ROW EXECUTE FUNCTION public.proplink_scoring_run_guard();

-- Server-only: no Data API access.
ALTER TABLE public.platform_settings_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scoring_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scoring_appeals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_settings_versions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.scoring_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.scoring_appeals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.platform_settings_versions_version_seq FROM PUBLIC, anon, authenticated;
