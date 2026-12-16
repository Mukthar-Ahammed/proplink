-- Developer Brief v3.0 §4 steps 6-7, §7, §8 (ADR-097): the Lead Investor is
-- chosen by sealed proposals, scored, with proof of funds checked by an
-- Admin; the winner has a set time to confirm. Additive only. Server-only
-- tables (RLS on, all privileges revoked): no client role can read a
-- proposal, sealed or not; the service decides who sees what, and the
-- triggers below refuse late changes whatever the caller.

CREATE TYPE public."LeadCompetitionStatus" AS ENUM
  ('OPEN', 'CHECKING_FUNDS', 'OFFERING', 'DECIDED', 'FAILED');
CREATE TYPE public."LeadProposalStatus" AS ENUM
  ('SUBMITTED', 'WITHDRAWN', 'EXCLUDED', 'OFFERED', 'CONFIRMED', 'DECLINED', 'LAPSED');
CREATE TYPE public."LeadProofStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE public.lead_competitions (
  id                  uuid PRIMARY KEY,
  "projectId"         uuid NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
  status              public."LeadCompetitionStatus" NOT NULL DEFAULT 'OPEN',
  "opensAt"           timestamp(3) NOT NULL,
  "closesAt"          timestamp(3) NOT NULL,
  -- 0 = the built-in defaults (no stored row), so no foreign key.
  "settingsVersion"   integer NOT NULL CHECK ("settingsVersion" >= 0),
  "scoringRunId"      uuid REFERENCES public.scoring_runs(id) ON DELETE RESTRICT,
  "offeredProposalId" uuid,
  "offerExpiresAt"    timestamp(3),
  "closedAt"          timestamp(3),
  "decidedAt"         timestamp(3),
  "endedAt"           timestamp(3),
  "createdAt"         timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT lead_competitions_window CHECK ("closesAt" > "opensAt"),
  CONSTRAINT lead_competitions_state CHECK (
    (status = 'OFFERING') = ("offeredProposalId" IS NOT NULL AND "offerExpiresAt" IS NOT NULL)
    AND (status NOT IN ('OPEN', 'CHECKING_FUNDS') OR "scoringRunId" IS NULL)
    AND (status NOT IN ('OFFERING', 'DECIDED') OR "scoringRunId" IS NOT NULL)
    AND (status <> 'DECIDED' OR "decidedAt" IS NOT NULL)
    AND ((status IN ('DECIDED', 'FAILED')) = ("endedAt" IS NOT NULL))
  )
);
-- One live round per project.
CREATE UNIQUE INDEX lead_competitions_live ON public.lead_competitions ("projectId") WHERE "endedAt" IS NULL;
CREATE INDEX lead_competitions_due ON public.lead_competitions (status, "closesAt") WHERE "endedAt" IS NULL;

CREATE TABLE public.lead_proposals (
  id                       uuid PRIMARY KEY,
  "competitionId"          uuid NOT NULL REFERENCES public.lead_competitions(id) ON DELETE RESTRICT,
  "projectId"              uuid NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
  "investorId"             uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  plan                     text NOT NULL CHECK (char_length(btrim(plan)) BETWEEN 20 AND 5000),
  "budgetGBP"              bigint NOT NULL CHECK ("budgetGBP" BETWEEN 100 AND 100000000000),
  "timelineWeeks"          integer NOT NULL CHECK ("timelineWeeks" BETWEEN 1 AND 260),
  -- Share of the net profit offered to the Co-Investors, in basis points.
  "coInvestorShareBasisPoints" integer NOT NULL CHECK ("coInvestorShareBasisPoints" BETWEEN 0 AND 10000),
  "proofFileId"            uuid NOT NULL REFERENCES public.uploaded_files(id) ON DELETE RESTRICT,
  "proofStatus"            public."LeadProofStatus" NOT NULL DEFAULT 'PENDING',
  "proofDecidedBy"         uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "proofDecidedAt"         timestamp(3),
  "proofReason"            text CHECK ("proofReason" IS NULL OR char_length("proofReason") BETWEEN 3 AND 1000),
  status                   public."LeadProposalStatus" NOT NULL DEFAULT 'SUBMITTED',
  "statusReason"           text CHECK ("statusReason" IS NULL OR char_length("statusReason") BETWEEN 3 AND 500),
  "submittedAt"            timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"              timestamp(3) NOT NULL,
  "decidedAt"              timestamp(3),
  CONSTRAINT lead_proposals_proof_decision CHECK (
    ("proofStatus" = 'PENDING') = ("proofDecidedBy" IS NULL AND "proofDecidedAt" IS NULL)
    AND ("proofStatus" <> 'REJECTED' OR "proofReason" IS NOT NULL)
  ),
  CONSTRAINT lead_proposals_offered_need_funds CHECK (
    status NOT IN ('OFFERED', 'CONFIRMED') OR "proofStatus" = 'APPROVED'
  )
);
CREATE UNIQUE INDEX lead_proposals_one_per_round ON public.lead_proposals ("competitionId", "investorId");
CREATE INDEX lead_proposals_investor ON public.lead_proposals ("investorId", "submittedAt");
CREATE INDEX lead_proposals_proof_queue ON public.lead_proposals ("submittedAt")
  WHERE "proofStatus" = 'PENDING' AND status = 'SUBMITTED';

ALTER TABLE public.lead_competitions
  ADD CONSTRAINT lead_competitions_offered_fk FOREIGN KEY ("offeredProposalId")
  REFERENCES public.lead_proposals(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.proplink_lead_proposal_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  round_open boolean;
  content_changed boolean;
BEGIN
  SELECT c.status = 'OPEN' AND CURRENT_TIMESTAMP < c."closesAt" AND c."projectId" = NEW."projectId"
    INTO round_open
    FROM public.lead_competitions c WHERE c.id = NEW."competitionId";

  IF TG_OP = 'INSERT' THEN
    IF NOT coalesce(round_open, false) THEN
      RAISE EXCEPTION 'Proposals are accepted only while the round is open'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'SUBMITTED' OR NEW."proofStatus" <> 'PENDING' THEN
      RAISE EXCEPTION 'A proposal starts submitted, with its proof of funds unchecked'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW."investorId" AND p.role = 'INVESTOR' AND p.active AND p."kycStatus" = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'Only an active, KYC-approved Investor proposes to lead'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NEW."competitionId" <> OLD."competitionId" OR NEW."projectId" <> OLD."projectId"
       OR NEW."investorId" <> OLD."investorId" OR NEW."submittedAt" <> OLD."submittedAt" THEN
      RAISE EXCEPTION 'A proposal''s round and author cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
    content_changed := NEW.plan <> OLD.plan OR NEW."budgetGBP" <> OLD."budgetGBP"
      OR NEW."timelineWeeks" <> OLD."timelineWeeks"
      OR NEW."coInvestorShareBasisPoints" <> OLD."coInvestorShareBasisPoints"
      OR NEW."proofFileId" <> OLD."proofFileId";
    -- Sealed and final once the window closes (Brief §4 step 7).
    IF content_changed AND NOT (coalesce(round_open, false) AND OLD.status = 'SUBMITTED') THEN
      RAISE EXCEPTION 'A proposal can change only while the round is open'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."proofFileId" <> OLD."proofFileId" THEN
      IF NEW."proofStatus" <> 'PENDING' THEN
        RAISE EXCEPTION 'A new proof of funds must be checked again'
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW."proofStatus" <> OLD."proofStatus" THEN
      IF OLD."proofStatus" <> 'PENDING' OR NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = NEW."proofDecidedBy" AND p.role = 'ADMIN' AND p.active
      ) THEN
        RAISE EXCEPTION 'Only an Admin decides an unchecked proof of funds'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
    IF NEW.status <> OLD.status AND NOT (
      (OLD.status = 'SUBMITTED' AND NEW.status = 'WITHDRAWN' AND coalesce(round_open, false)) OR
      (OLD.status = 'SUBMITTED' AND NEW.status IN ('OFFERED', 'EXCLUDED')) OR
      (OLD.status = 'OFFERED' AND NEW.status IN ('CONFIRMED', 'DECLINED', 'LAPSED', 'SUBMITTED'))
    ) THEN
      RAISE EXCEPTION 'A proposal cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW."proofFileId" <> OLD."proofFileId" THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.uploaded_files f
      WHERE f.id = NEW."proofFileId" AND f."ownerId" = NEW."investorId"
        AND f.purpose = 'document' AND f.status = 'AVAILABLE'
    ) THEN
      RAISE EXCEPTION 'Proof of funds must be the investor''s own scanned upload'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_lead_proposal_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER lead_proposals_guard
  BEFORE INSERT OR UPDATE ON public.lead_proposals
  FOR EACH ROW EXECUTE FUNCTION public.proplink_lead_proposal_guard();
CREATE TRIGGER lead_proposals_no_delete
  BEFORE DELETE ON public.lead_proposals
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

CREATE OR REPLACE FUNCTION public.proplink_lead_competition_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NOT EXISTS (
      SELECT 1 FROM public.investor_projects p
      WHERE p.id = NEW."projectId" AND p.status = 'PUBLISHED' AND p."leadInvestorId" IS NULL
    ) THEN
      RAISE EXCEPTION 'A Lead competition opens on a published project without a Lead'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW."opensAt" <> OLD."opensAt"
     OR NEW."settingsVersion" <> OLD."settingsVersion" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A round''s project and settings cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."endedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'An ended round cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."scoringRunId" IS NOT NULL AND NEW."scoringRunId" IS DISTINCT FROM OLD."scoringRunId" THEN
    RAISE EXCEPTION 'A round''s scoring cannot be replaced' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'OPEN' AND NEW.status IN ('CHECKING_FUNDS', 'OFFERING', 'FAILED')) OR
    (OLD.status = 'CHECKING_FUNDS' AND NEW.status IN ('OFFERING', 'FAILED')) OR
    (OLD.status = 'OFFERING' AND NEW.status IN ('DECIDED', 'FAILED'))
  ) THEN
    RAISE EXCEPTION 'A round cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- An offer goes only to a proposal of this round with checked funds.
  IF NEW."offeredProposalId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.lead_proposals lp
    WHERE lp.id = NEW."offeredProposalId" AND lp."competitionId" = NEW.id
      AND lp."proofStatus" = 'APPROVED'
  ) THEN
    RAISE EXCEPTION 'An offer goes to a proposal in this round with checked proof of funds'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_lead_competition_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER lead_competitions_guard
  BEFORE INSERT OR UPDATE ON public.lead_competitions
  FOR EACH ROW EXECUTE FUNCTION public.proplink_lead_competition_guard();
CREATE TRIGGER lead_competitions_no_delete
  BEFORE DELETE ON public.lead_competitions
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.lead_competitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lead_competitions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.lead_proposals FROM PUBLIC, anon, authenticated;

-- The project's Lead may now also come from the confirmed competition winner.
CREATE OR REPLACE FUNCTION public.proplink_investor_project_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PUBLISHED' OR NEW."leadInvestorId" IS NOT NULL THEN
      RAISE EXCEPTION 'A project starts published, without a Lead'
        USING ERRCODE = 'check_violation';
    END IF;
    -- TRD AG-5: only the Agent on an ACTIVE mandate for this listing publishes.
    IF NOT EXISTS (
      SELECT 1 FROM public.mandates m
      WHERE m.id = NEW."mandateId" AND m.status = 'ACTIVE'
        AND m."listingId" = NEW."listingId" AND m."agentId" = NEW."agentId"
    ) THEN
      RAISE EXCEPTION 'Projects are published from an active mandate by its Agent'
        USING ERRCODE = 'check_violation';
    END IF;
    -- The Agent, or Admin on the Agent's behalf (TRD matrix).
    IF NEW."publishedBy" <> NEW."agentId" AND NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."publishedBy" AND p.role = 'ADMIN'
    ) THEN
      RAISE EXCEPTION 'Only the mandated Agent or Admin publishes'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."mandateId" <> OLD."mandateId" OR NEW."listingId" <> OLD."listingId"
     OR NEW."agentId" <> OLD."agentId" OR NEW."publishedBy" <> OLD."publishedBy"
     OR NEW."publishedAt" <> OLD."publishedAt" THEN
    RAISE EXCEPTION 'A project''s origin cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('SOLD', 'CLOSED') THEN
    RAISE EXCEPTION 'A sold or closed project cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'PUBLISHED' AND NEW.status IN ('OPEN_FOR_INVESTMENT', 'CLOSED')) OR
    (OLD.status = 'OPEN_FOR_INVESTMENT' AND NEW.status IN ('FUNDED', 'CLOSED')) OR
    (OLD.status = 'FUNDED' AND NEW.status IN ('OPEN_FOR_INVESTMENT', 'IN_WORKS', 'CLOSED')) OR
    (OLD.status = 'IN_WORKS' AND NEW.status = 'COMPLETED') OR
    (OLD.status = 'COMPLETED' AND NEW.status = 'LISTED_FOR_SALE') OR
    (OLD.status = 'LISTED_FOR_SALE' AND NEW.status = 'SOLD')
  ) THEN
    RAISE EXCEPTION 'Project cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- Terms investors pledge against are fixed once the project opens.
  IF OLD.status <> 'PUBLISHED' AND (
       NEW."capitalRequiredGBP" <> OLD."capitalRequiredGBP"
       OR NEW."minimumPledgeGBP" <> OLD."minimumPledgeGBP"
       OR NEW."purchaseGBP" <> OLD."purchaseGBP"
       OR NEW."marketValueGBP" <> OLD."marketValueGBP"
       OR NEW."expectedProfitGBP" IS DISTINCT FROM OLD."expectedProfitGBP"
       OR NEW."expectedMonths" IS DISTINCT FROM OLD."expectedMonths"
       OR NEW.mode <> OLD.mode) THEN
    RAISE EXCEPTION 'Project terms are fixed once it opens for investment'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."fundingDeadline" <> OLD."fundingDeadline"
     AND OLD.status NOT IN ('PUBLISHED', 'OPEN_FOR_INVESTMENT') THEN
    RAISE EXCEPTION 'The funding deadline changes only before funding completes'
      USING ERRCODE = 'check_violation';
  END IF;
  -- The Lead is set once, from the approved nomination, and never replaced.
  IF OLD."leadInvestorId" IS NOT NULL
     AND NEW."leadInvestorId" IS DISTINCT FROM OLD."leadInvestorId" THEN
    RAISE EXCEPTION 'A project''s Lead Investor cannot change' USING ERRCODE = 'check_violation';
  END IF;
  -- ADR-097: or from the confirmed winner of the project's Lead competition.
  IF OLD."leadInvestorId" IS NULL AND NEW."leadInvestorId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.project_lead_nominations n
    WHERE n."projectId" = NEW.id AND n."investorId" = NEW."leadInvestorId"
      AND n.status = 'APPROVED'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.lead_proposals lp
    WHERE lp."projectId" = NEW.id AND lp."investorId" = NEW."leadInvestorId"
      AND lp.status = 'CONFIRMED'
  ) THEN
    RAISE EXCEPTION 'The Lead comes from an Admin-approved nomination or the confirmed competition winner'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    NEW."statusChangedAt" := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END;
$$;
