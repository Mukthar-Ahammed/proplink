-- ADR-099 (Brief v3.0 §4 step 8, §7; Interpreted): the project Solicitor is
-- chosen by competition. After the Lead confirms, eligible Solicitors
-- (approved, subscribed, region and experience) confirm a fixed fee and
-- disbursements for this project; fee and reviews decide, the least recently
-- appointed wins a tie. The Admin then opens the workspace (appointment).
-- Additive: two new tables, server-only.

CREATE TYPE public."SolicitorCompetitionStatus" AS ENUM ('OPEN', 'DECIDED', 'APPOINTED', 'FAILED');
CREATE TYPE public."SolicitorBidStatus" AS ENUM ('SUBMITTED', 'WITHDRAWN', 'EXCLUDED', 'APPOINTED', 'NOT_CHOSEN');

CREATE TABLE public.solicitor_competitions (
    "id"              UUID NOT NULL,
    "projectId"       UUID NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
    "status"          public."SolicitorCompetitionStatus" NOT NULL DEFAULT 'OPEN',
    "opensAt"         TIMESTAMP(3) NOT NULL,
    "closesAt"        TIMESTAMP(3) NOT NULL,
    -- 0 = the built-in defaults (no stored row).
    "settingsVersion" INTEGER NOT NULL CHECK ("settingsVersion" >= 0),
    "scoringRunId"    UUID REFERENCES public.scoring_runs(id) ON DELETE RESTRICT,
    "winnerBidId"     UUID,
    "decidedAt"       TIMESTAMP(3),
    "endedAt"         TIMESTAMP(3),
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "solicitor_competitions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_competitions_window CHECK ("closesAt" > "opensAt"),
    CONSTRAINT solicitor_competitions_state CHECK (
      ("status" <> 'OPEN' OR ("scoringRunId" IS NULL AND "winnerBidId" IS NULL)) AND
      ("status" NOT IN ('DECIDED', 'APPOINTED') OR
        ("scoringRunId" IS NOT NULL AND "winnerBidId" IS NOT NULL AND "decidedAt" IS NOT NULL)) AND
      (("status" IN ('APPOINTED', 'FAILED')) = ("endedAt" IS NOT NULL))
    )
);
CREATE UNIQUE INDEX solicitor_competitions_live ON public.solicitor_competitions ("projectId")
  WHERE "endedAt" IS NULL;

CREATE TABLE public.solicitor_bids (
    "id"                  UUID NOT NULL,
    "competitionId"       UUID NOT NULL REFERENCES public.solicitor_competitions(id) ON DELETE RESTRICT,
    "projectId"           UUID NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
    "solicitorId"         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    "firmId"              UUID NOT NULL REFERENCES public.solicitor_firms(id) ON DELETE RESTRICT,
    "feeGBP"              BIGINT NOT NULL,
    "disbursementsGBP"    BIGINT NOT NULL,
    "disbursementsNote"   TEXT,
    "noConflictConfirmed" BOOLEAN NOT NULL,
    "status"              public."SolicitorBidStatus" NOT NULL DEFAULT 'SUBMITTED',
    "statusReason"        TEXT,
    "conflictRaisedBy"    UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
    "conflictNote"        TEXT,
    "conflictRaisedAt"    TIMESTAMP(3),
    "submittedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"           TIMESTAMP(3) NOT NULL,
    "decidedAt"           TIMESTAMP(3),
    CONSTRAINT "solicitor_bids_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_bids_one_per_round UNIQUE ("competitionId", "solicitorId"),
    CONSTRAINT solicitor_bids_fields CHECK (
      "feeGBP" BETWEEN 1 AND 10000000000 AND
      "disbursementsGBP" BETWEEN 0 AND 10000000000 AND
      ("disbursementsNote" IS NULL OR length(btrim("disbursementsNote")) BETWEEN 1 AND 1000) AND
      "noConflictConfirmed" AND
      ("statusReason" IS NULL OR length(btrim("statusReason")) BETWEEN 1 AND 500) AND
      (("conflictRaisedBy" IS NULL) = ("conflictNote" IS NULL)) AND
      (("conflictRaisedBy" IS NULL) = ("conflictRaisedAt" IS NULL)) AND
      ("conflictNote" IS NULL OR length(btrim("conflictNote")) BETWEEN 3 AND 1000)
    )
);
CREATE INDEX solicitor_bids_solicitor_idx ON public.solicitor_bids ("solicitorId");

ALTER TABLE public.solicitor_competitions
  ADD CONSTRAINT solicitor_competitions_winner_fkey
  FOREIGN KEY ("winnerBidId") REFERENCES public.solicitor_bids(id) ON DELETE RESTRICT;

-- ── Bids: sealed, from approved Solicitors, frozen after close ────────────
CREATE OR REPLACE FUNCTION public.proplink_solicitor_bid_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  round public.solicitor_competitions%ROWTYPE;
  project public.investor_projects%ROWTYPE;
BEGIN
  SELECT * INTO round FROM public.solicitor_competitions WHERE id = NEW."competitionId";
  IF TG_OP = 'INSERT' THEN
    IF round.id IS NULL OR round."projectId" <> NEW."projectId" OR round.status <> 'OPEN'
       OR round."endedAt" IS NOT NULL OR CURRENT_TIMESTAMP >= round."closesAt" THEN
      RAISE EXCEPTION 'Bids are taken only while the round is open' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'SUBMITTED' OR NEW."conflictRaisedBy" IS NOT NULL THEN
      RAISE EXCEPTION 'A bid starts as submitted' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      JOIN public.solicitor_applications a ON a."profileId" = p.id
      JOIN public.solicitor_firms f ON f.id = a."firmId"
      WHERE p.id = NEW."solicitorId" AND p.role = 'SOLICITOR' AND p.active
        AND a.status = 'APPROVED' AND a."firmId" = NEW."firmId" AND f.status = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'Only approved Solicitors bid, for their own approved firm'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW."competitionId" <> OLD."competitionId"
     OR NEW."projectId" <> OLD."projectId" OR NEW."solicitorId" <> OLD."solicitorId"
     OR NEW."firmId" <> OLD."firmId" OR NEW."submittedAt" <> OLD."submittedAt" THEN
    RAISE EXCEPTION 'A bid''s identity never changes' USING ERRCODE = 'check_violation';
  END IF;
  -- Fee layer 2 (Brief §6): the figures are fixed once bidding closes.
  IF (NEW."feeGBP", NEW."disbursementsGBP", NEW."disbursementsNote", NEW."noConflictConfirmed")
     IS DISTINCT FROM (OLD."feeGBP", OLD."disbursementsGBP", OLD."disbursementsNote", OLD."noConflictConfirmed")
     AND (round.status <> 'OPEN' OR CURRENT_TIMESTAMP >= round."closesAt" OR OLD.status <> 'SUBMITTED') THEN
    RAISE EXCEPTION 'Bids are fixed once bidding closes' USING ERRCODE = 'check_violation';
  END IF;
  -- A conflict is raised once, by the project's Lead Investor or Agent.
  IF OLD."conflictRaisedBy" IS NOT NULL
     AND (NEW."conflictRaisedBy", NEW."conflictNote", NEW."conflictRaisedAt")
       IS DISTINCT FROM (OLD."conflictRaisedBy", OLD."conflictNote", OLD."conflictRaisedAt") THEN
    RAISE EXCEPTION 'A raised conflict stays on record' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."conflictRaisedBy" IS NULL AND NEW."conflictRaisedBy" IS NOT NULL THEN
    SELECT * INTO project FROM public.investor_projects WHERE id = NEW."projectId";
    IF NEW."conflictRaisedBy" NOT IN (project."agentId", project."leadInvestorId")
       OR round.status <> 'DECIDED' OR round."winnerBidId" <> NEW.id THEN
      RAISE EXCEPTION 'The project''s Lead Investor or Agent raises a conflict about the winning bid'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'SUBMITTED' AND NEW.status = 'WITHDRAWN'
        AND round.status = 'OPEN' AND CURRENT_TIMESTAMP < round."closesAt") OR
      (OLD.status = 'SUBMITTED' AND NEW.status IN ('EXCLUDED', 'APPOINTED', 'NOT_CHOSEN')
        AND round.status <> 'OPEN')
    ) THEN
      RAISE EXCEPTION 'Bid status cannot change from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_bid_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_solicitor_bid_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_bids
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_bid_guard();
CREATE TRIGGER proplink_solicitor_bid_no_delete
  BEFORE DELETE ON public.solicitor_bids
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

-- ── Rounds: one live per project; allowed steps only ──────────────────────
CREATE OR REPLACE FUNCTION public.proplink_solicitor_competition_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW."endedAt" IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.investor_projects p
      WHERE p.id = NEW."projectId" AND p."leadInvestorId" IS NOT NULL
        AND p.status IN ('OPEN_FOR_INVESTMENT', 'FUNDED', 'IN_WORKS')
    ) OR EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s."projectId" = NEW."projectId" AND s.status IN ('INVITED', 'ACTIVE')
    ) THEN
      RAISE EXCEPTION 'A Solicitor round opens on a project with its Lead and no Solicitor'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."endedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'An ended round is a record' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW."projectId" <> OLD."projectId" OR NEW."opensAt" <> OLD."opensAt"
     OR NEW."settingsVersion" <> OLD."settingsVersion" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A round''s identity never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."scoringRunId" IS NOT NULL AND NEW."scoringRunId" IS DISTINCT FROM OLD."scoringRunId" THEN
    RAISE EXCEPTION 'A round''s scoring cannot be replaced' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."closesAt" <> OLD."closesAt" AND (OLD.status <> 'OPEN' OR NEW."closesAt" < OLD."closesAt") THEN
    RAISE EXCEPTION 'Only an open round''s window is extended' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'OPEN' AND NEW.status IN ('DECIDED', 'FAILED')) OR
    (OLD.status = 'DECIDED' AND NEW.status IN ('APPOINTED', 'FAILED'))
  ) THEN
    RAISE EXCEPTION 'Round status cannot change from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."winnerBidId" IS NOT NULL AND NEW."winnerBidId" IS DISTINCT FROM OLD."winnerBidId"
     AND NOT EXISTS (
       SELECT 1 FROM public.solicitor_bids b
       WHERE b.id = NEW."winnerBidId" AND b."competitionId" = NEW.id AND b.status = 'SUBMITTED'
     ) THEN
    RAISE EXCEPTION 'The winner is a standing bid in this round' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_competition_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_solicitor_competition_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_competitions
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_competition_guard();
CREATE TRIGGER proplink_solicitor_competition_no_delete
  BEFORE DELETE ON public.solicitor_competitions
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.solicitor_competitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitor_bids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.solicitor_competitions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.solicitor_bids FROM PUBLIC, anon, authenticated;

-- ── Appointment from the winning bid (ADR-099) ─────────────────────────
-- The project_solicitors guard (20261127020000) also accepts an appointment
-- that follows the round's winner. Otherwise unchanged.
CREATE OR REPLACE FUNCTION public.proplink_project_solicitor_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_firm_name TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'INVITED' THEN
      RAISE EXCEPTION 'A Solicitor starts as an invitation' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."invitedBy" AND p.role = 'ADMIN'
    ) THEN
      RAISE EXCEPTION 'Admin invites Solicitors' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'Solicitors are appointed to live projects' USING ERRCODE = 'check_violation';
    END IF;
    SELECT f.name INTO v_firm_name
    FROM public.solicitor_firms f
    WHERE f.id = NEW."firmId" AND f.status = 'APPROVED';
    IF v_firm_name IS NULL THEN
      RAISE EXCEPTION 'Solicitors are appointed from an approved firm' USING ERRCODE = 'check_violation';
    END IF;
    NEW.firm := v_firm_name;
    -- S3: the Solicitor's confirmation and quote come from the Solicitor.
    IF NEW."conflictConfirmedAt" IS NOT NULL OR NEW."feeQuoteGBP" IS NOT NULL
       OR NEW."feeQuoteNote" IS NOT NULL THEN
      RAISE EXCEPTION 'The Solicitor confirms and quotes when accepting' USING ERRCODE = 'check_violation';
    END IF;
    -- S3: appointed from the Lead Investor's open choice of this firm (with
    -- no conflict raised by the Agent), or with a recorded reason.
    -- ADR-099: or from the Solicitor round's winning bid (same Solicitor and
    -- firm) with no conflict raised by the Lead Investor or the Agent.
    IF NEW."appointedDirectlyReason" IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.solicitor_selections c
      WHERE c."projectId" = NEW."projectId" AND c.status = 'PROPOSED'
        AND c."firmId" = NEW."firmId"
        AND c."agentResponse" IS DISTINCT FROM 'CONFLICT'
    ) AND NOT EXISTS (
      SELECT 1 FROM public.solicitor_competitions sc
      JOIN public.solicitor_bids b ON b.id = sc."winnerBidId"
      WHERE sc."projectId" = NEW."projectId" AND sc.status = 'DECIDED' AND sc."endedAt" IS NULL
        AND b."firmId" = NEW."firmId" AND b."solicitorId" = NEW."profileId"
        AND b."conflictRaisedBy" IS NULL
    ) THEN
      RAISE EXCEPTION 'Appoint from the Lead Investor''s choice, or record a reason' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."profileId" IS NOT NULL THEN
      PERFORM 1 FROM public.profiles p WHERE p.id = NEW."profileId" FOR UPDATE;
      IF NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = NEW."profileId" AND p.role = 'SOLICITOR' AND p.active
      ) THEN
        RAISE EXCEPTION 'Only an active Solicitor account can be instructed' USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.project_solicitors s
        WHERE s."profileId" = NEW."profileId" AND s."firmId" <> NEW."firmId"
          AND s.status IN ('INVITED', 'ACTIVE', 'CLOSED')
      ) THEN
        RAISE EXCEPTION 'A Solicitor works for one firm' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW.email <> OLD.email
     OR NEW."invitedBy" <> OLD."invitedBy" OR NEW."invitedAt" <> OLD."invitedAt"
     OR NEW."firmId" <> OLD."firmId" OR NEW.firm <> OLD.firm
     OR NEW."appointedDirectlyReason" IS DISTINCT FROM OLD."appointedDirectlyReason"
     OR (OLD."profileId" IS NOT NULL AND NEW."profileId" IS DISTINCT FROM OLD."profileId") THEN
    RAISE EXCEPTION 'A Solicitor appointment cannot be moved' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'INVITED' AND NEW.status IN ('ACTIVE', 'REVOKED')) OR
    (OLD.status = 'ACTIVE' AND NEW.status = 'CLOSED')
  ) THEN
    RAISE EXCEPTION 'Solicitor cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('CLOSED', 'REVOKED') THEN
    RAISE EXCEPTION 'A closed Solicitor appointment cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'ACTIVE' AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = NEW."profileId" AND p.role = 'SOLICITOR' AND p.active
  ) THEN
    RAISE EXCEPTION 'The account must be a Solicitor' USING ERRCODE = 'check_violation';
  END IF;
  -- S3: the confirmation and quote are given while invited, then fixed.
  IF OLD.status <> 'INVITED' AND (
       NEW."conflictConfirmedAt" IS DISTINCT FROM OLD."conflictConfirmedAt"
       OR NEW."feeQuoteGBP" IS DISTINCT FROM OLD."feeQuoteGBP"
       OR NEW."feeQuoteNote" IS DISTINCT FROM OLD."feeQuoteNote") THEN
    RAISE EXCEPTION 'The confirmation and fee quote are fixed once accepted' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'INVITED' AND NEW.status = 'ACTIVE' THEN
    IF NEW."conflictConfirmedAt" IS NULL THEN
      RAISE EXCEPTION 'The Solicitor confirms they have no conflict of interest' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.solicitor_firms f WHERE f.id = NEW."firmId" AND f.status = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'This firm is not approved at the moment' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM public.profiles p WHERE p.id = NEW."profileId" FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s."profileId" = NEW."profileId" AND s.id <> NEW.id
        AND s."firmId" <> NEW."firmId" AND s.status IN ('ACTIVE', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'A Solicitor works for one firm' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."endedBy" IS NOT NULL AND NOT (
    EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."endedBy" AND p.role = 'ADMIN'
    ) OR (
      -- The instructed person declines their own instruction.
      OLD.status = 'INVITED' AND NEW.status = 'REVOKED'
      AND OLD."profileId" IS NOT NULL AND NEW."endedBy" = OLD."profileId"
    )
  ) THEN
    RAISE EXCEPTION 'Admin closes Solicitor accounts' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_solicitor_guard() FROM PUBLIC, anon, authenticated;
