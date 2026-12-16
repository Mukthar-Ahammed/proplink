-- Developer Brief v3.0, phase V3-2: agents compete for a Landlord listing in
-- a timed round, are scored, and the Landlord shortlists up to three for a
-- free valuation visit (ADR-092). Additive.

CREATE TYPE public."AgentCompetitionStatus" AS ENUM ('OPEN', 'CLOSED', 'LEGACY');

CREATE TABLE public.agent_competitions (
    "id" UUID NOT NULL,
    "listingId" UUID NOT NULL,
    "status" public."AgentCompetitionStatus" NOT NULL DEFAULT 'OPEN',
    "opensAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closesAt" TIMESTAMP(3) NOT NULL,
    "settingsVersion" INTEGER NOT NULL,
    "scoringRunId" UUID,
    "closedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_competitions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_competitions_listingId_fkey" FOREIGN KEY ("listingId")
      REFERENCES public.landlord_listings ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT agent_competitions_window CHECK ("closesAt" > "opensAt"),
    CONSTRAINT agent_competitions_closed CHECK (
      ("status" = 'CLOSED') = ("closedAt" IS NOT NULL AND "scoringRunId" IS NOT NULL)
    )
);
CREATE INDEX "agent_competitions_listing" ON public.agent_competitions ("listingId", "createdAt");
CREATE INDEX "agent_competitions_due" ON public.agent_competitions ("status", "closesAt");
-- One live round per listing; two requests opening a round at once: one wins.
CREATE UNIQUE INDEX "agent_competitions_one_live" ON public.agent_competitions ("listingId")
  WHERE "endedAt" IS NULL;

ALTER TABLE public.agent_proposals
  ADD COLUMN "timelineWeeks" INTEGER,
  ADD COLUMN "competitionId" UUID,
  ADD CONSTRAINT "agent_proposals_competitionId_fkey" FOREIGN KEY ("competitionId")
    REFERENCES public.agent_competitions ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT agent_proposals_timeline CHECK ("timelineWeeks" IS NULL OR "timelineWeeks" BETWEEN 1 AND 260);
CREATE INDEX "agent_proposals_competition" ON public.agent_proposals ("competitionId");

CREATE TABLE public.agent_shortlist_entries (
    "competitionId" UUID NOT NULL,
    "proposalId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_shortlist_entries_pkey" PRIMARY KEY ("competitionId", "proposalId"),
    CONSTRAINT "agent_shortlist_entries_competitionId_fkey" FOREIGN KEY ("competitionId")
      REFERENCES public.agent_competitions ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "agent_shortlist_entries_proposalId_fkey" FOREIGN KEY ("proposalId")
      REFERENCES public.agent_proposals ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "agent_shortlist_agent" ON public.agent_shortlist_entries ("agentId");

-- Listings with proposals or visits already under way finish under the
-- earlier visit-first rules: one LEGACY round each.
INSERT INTO public.agent_competitions ("id", "listingId", "status", "closesAt", "settingsVersion")
SELECT gen_random_uuid(), l.id, 'LEGACY', CURRENT_TIMESTAMP + INTERVAL '1 second', 0
FROM public.landlord_listings l
WHERE l.status = 'APPROVED'
  AND (EXISTS (SELECT 1 FROM public.agent_proposals p WHERE p."listingId" = l.id)
    OR EXISTS (SELECT 1 FROM public.site_visits v WHERE v."listingId" = l.id));

-- At most three shortlisted agents per round, only once the round is scored,
-- and only for a proposal entered in that round. Enforced below the
-- application; the round's row lock makes concurrent shortlisting safe.
CREATE OR REPLACE FUNCTION public.proplink_agent_shortlist_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  round public.agent_competitions%ROWTYPE;
  taken INTEGER;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A shortlist entry cannot be changed or removed'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO round FROM public.agent_competitions c
    WHERE c.id = NEW."competitionId" FOR UPDATE;
  IF round.status <> 'CLOSED' OR round."endedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'Shortlisting opens when the round has been scored'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.agent_proposals p
       WHERE p.id = NEW."proposalId" AND p."competitionId" = NEW."competitionId"
         AND p."agentId" = NEW."agentId" AND p.status = 'SUBMITTED'
     ) THEN
    RAISE EXCEPTION 'Only an open proposal from this round can be shortlisted'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO taken FROM public.agent_shortlist_entries s
    WHERE s."competitionId" = NEW."competitionId";
  IF taken >= 3 THEN
    RAISE EXCEPTION 'A shortlist has at most three agents' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agent_shortlist_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER agent_shortlist_entries_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.agent_shortlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agent_shortlist_guard();

-- Server-only: no Data API access.
ALTER TABLE public.agent_competitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_shortlist_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_competitions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_shortlist_entries FROM PUBLIC, anon, authenticated;
