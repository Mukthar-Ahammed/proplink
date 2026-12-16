-- ADR-103 (Brief v3.0 §4 step 9, §7; Confirmed): the Co-Investor
-- competition. On a project whose Lead Investor won the Lead competition
-- (ADR-097), once the Lead has pledged, Co-Investors send sealed offers: an
-- amount and the profit share they ask. When the window closes the offers
-- are ranked (deterministic engine, ADR-091) and fill the unfunded amount
-- top-down; the last accepted offer may be part-filled. An accepted offer
-- becomes a pledge, and on these projects a Co-Investor's pledge comes only
-- from an accepted offer. Proof of funds is optional and scored.
-- Additive: two new server-only tables and a replaced pledge guard.
-- Rollback: rollback.sql in this directory.

CREATE TYPE public."CoInvestorRoundStatus" AS ENUM ('OPEN', 'DECIDED', 'FAILED');
CREATE TYPE public."CoInvestorOfferStatus" AS ENUM ('SUBMITTED', 'WITHDRAWN', 'ACCEPTED', 'NOT_CHOSEN', 'EXCLUDED');
CREATE TYPE public."CoInvestorProofStatus" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE public.co_investor_rounds (
    "id"              UUID NOT NULL,
    "projectId"       UUID NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
    "status"          public."CoInvestorRoundStatus" NOT NULL DEFAULT 'OPEN',
    "opensAt"         TIMESTAMP(3) NOT NULL,
    "closesAt"        TIMESTAMP(3) NOT NULL,
    -- 0 = the built-in defaults (no stored row).
    "settingsVersion" INTEGER NOT NULL CHECK ("settingsVersion" >= 0),
    "scoringRunId"    UUID REFERENCES public.scoring_runs(id) ON DELETE RESTRICT,
    -- The unfunded amount when the round closed, and how much it filled.
    "targetGBP"       BIGINT,
    "filledGBP"       BIGINT,
    "endedAt"         TIMESTAMP(3),
    "endedReason"     TEXT,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "co_investor_rounds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT co_investor_rounds_window CHECK ("closesAt" > "opensAt"),
    CONSTRAINT co_investor_rounds_state CHECK (
      (("status" = 'OPEN') = ("endedAt" IS NULL)) AND
      ("status" <> 'OPEN' OR ("scoringRunId" IS NULL AND "targetGBP" IS NULL AND "filledGBP" IS NULL)) AND
      ("status" <> 'DECIDED' OR ("scoringRunId" IS NOT NULL AND "targetGBP" > 0
        AND "filledGBP" BETWEEN 0 AND "targetGBP")) AND
      ("endedReason" IS NULL OR length(btrim("endedReason")) BETWEEN 3 AND 300)
    )
);
CREATE UNIQUE INDEX co_investor_rounds_live ON public.co_investor_rounds ("projectId")
  WHERE "endedAt" IS NULL;
CREATE INDEX co_investor_rounds_project ON public.co_investor_rounds ("projectId", "createdAt");

CREATE TABLE public.co_investor_offers (
    "id"               UUID NOT NULL,
    "roundId"          UUID NOT NULL REFERENCES public.co_investor_rounds(id) ON DELETE RESTRICT,
    "projectId"        UUID NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
    "investorId"       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    "amountGBP"        BIGINT NOT NULL,
    -- The share of the profit asked, in basis points (1500 = 15%).
    "shareBasisPoints" INTEGER NOT NULL,
    "proofFileId"      UUID REFERENCES public.uploaded_files(id) ON DELETE RESTRICT,
    "proofStatus"      public."CoInvestorProofStatus" NOT NULL DEFAULT 'NONE',
    "proofDecidedBy"   UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
    "proofDecidedAt"   TIMESTAMP(3),
    "proofReason"      TEXT,
    "status"           public."CoInvestorOfferStatus" NOT NULL DEFAULT 'SUBMITTED',
    "statusReason"     TEXT,
    "acceptedGBP"      BIGINT,
    -- Checked at commit: the offer is accepted, then its pledge is written.
    "pledgeId"         UUID UNIQUE REFERENCES public.project_pledges(id)
                         ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
    "submittedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"        TIMESTAMP(3) NOT NULL,
    "decidedAt"        TIMESTAMP(3),
    CONSTRAINT "co_investor_offers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT co_investor_offers_one_per_round UNIQUE ("roundId", "investorId"),
    CONSTRAINT co_investor_offers_fields CHECK (
      "amountGBP" BETWEEN 1 AND 100000000000000 AND
      "shareBasisPoints" BETWEEN 1 AND 10000 AND
      (("proofFileId" IS NULL) = ("proofStatus" = 'NONE')) AND
      (("proofStatus" IN ('APPROVED', 'REJECTED')) = ("proofDecidedBy" IS NOT NULL)) AND
      (("proofDecidedBy" IS NULL) = ("proofDecidedAt" IS NULL)) AND
      ("proofStatus" <> 'REJECTED' OR "proofReason" IS NOT NULL) AND
      ("proofReason" IS NULL OR length(btrim("proofReason")) BETWEEN 3 AND 500) AND
      ("statusReason" IS NULL OR length(btrim("statusReason")) BETWEEN 3 AND 500) AND
      ("acceptedGBP" IS NULL OR "acceptedGBP" BETWEEN 1 AND "amountGBP") AND
      ("status" NOT IN ('ACCEPTED') OR ("acceptedGBP" IS NOT NULL AND "pledgeId" IS NOT NULL)) AND
      ("status" IN ('ACCEPTED', 'EXCLUDED') OR ("acceptedGBP" IS NULL AND "pledgeId" IS NULL)) AND
      (("acceptedGBP" IS NULL) = ("pledgeId" IS NULL)) AND
      (("status" IN ('SUBMITTED', 'WITHDRAWN')) = ("decidedAt" IS NULL)) AND
      ("status" <> 'EXCLUDED' OR "statusReason" IS NOT NULL)
    )
);
CREATE INDEX co_investor_offers_investor ON public.co_investor_offers ("investorId", "submittedAt");
CREATE INDEX co_investor_offers_project ON public.co_investor_offers ("projectId");
CREATE INDEX co_investor_offers_proof ON public.co_investor_offers ("proofStatus") WHERE "proofStatus" = 'PENDING';

-- ── Rounds: on a competition-led project; allowed steps only ─────────────
CREATE OR REPLACE FUNCTION public.proplink_co_investor_round_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NOT EXISTS (
      SELECT 1 FROM public.investor_projects p
      WHERE p.id = NEW."projectId" AND p.status = 'OPEN_FOR_INVESTMENT'
        AND p."leadInvestorId" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.lead_proposals lp
          WHERE lp."projectId" = p.id AND lp.status = 'CONFIRMED'
            AND lp."investorId" = p."leadInvestorId"
        )
    ) THEN
      RAISE EXCEPTION 'A Co-Investor round opens on a project raising money under its competition Lead'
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
  IF NEW."closesAt" <> OLD."closesAt" AND (NEW.status <> 'OPEN' OR NEW."closesAt" < OLD."closesAt") THEN
    RAISE EXCEPTION 'Only an open round''s window is extended' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (OLD.status = 'OPEN' AND NEW.status IN ('DECIDED', 'FAILED')) THEN
    RAISE EXCEPTION 'Round status cannot change from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_co_investor_round_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_co_investor_round_guard
  BEFORE INSERT OR UPDATE ON public.co_investor_rounds
  FOR EACH ROW EXECUTE FUNCTION public.proplink_co_investor_round_guard();
CREATE TRIGGER proplink_co_investor_round_no_delete
  BEFORE DELETE ON public.co_investor_rounds
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

-- ── Offers: sealed while open, from eligible Investors, fixed after close ─
CREATE OR REPLACE FUNCTION public.proplink_co_investor_offer_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  round public.co_investor_rounds%ROWTYPE;
  project public.investor_projects%ROWTYPE;
  round_open BOOLEAN;
  remaining BIGINT;
BEGIN
  SELECT * INTO round FROM public.co_investor_rounds WHERE id = NEW."roundId";
  round_open := round.status = 'OPEN' AND CURRENT_TIMESTAMP < round."closesAt";
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO project FROM public.investor_projects WHERE id = NEW."projectId";
    IF round.id IS NULL OR round."projectId" <> NEW."projectId" OR NOT coalesce(round_open, false) THEN
      RAISE EXCEPTION 'Offers are taken only while the round is open' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'SUBMITTED' OR NEW."acceptedGBP" IS NOT NULL OR NEW."pledgeId" IS NOT NULL
       OR NEW."proofStatus" NOT IN ('NONE', 'PENDING') THEN
      RAISE EXCEPTION 'An offer starts as submitted' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."investorId" = project."leadInvestorId" THEN
      RAISE EXCEPTION 'The Lead Investor pledges directly' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW."investorId" AND p.role = 'INVESTOR' AND p.active AND p."kycStatus" = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'Only an active, KYC-approved Investor makes an offer'
        USING ERRCODE = 'check_violation';
    END IF;
    -- At least the minimum pledge, unless less than that is still unfunded.
    SELECT project."capitalRequiredGBP" - COALESCE(sum(pl."amountGBP"), 0) INTO remaining
      FROM public.project_pledges pl
      WHERE pl."projectId" = NEW."projectId" AND pl.status IN ('PLEDGED', 'BINDING');
    IF NEW."amountGBP" < LEAST(project."minimumPledgeGBP", remaining) THEN
      RAISE EXCEPTION 'An offer is at least the minimum pledge' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."roundId" <> OLD."roundId" OR NEW."projectId" <> OLD."projectId"
     OR NEW."investorId" <> OLD."investorId" OR NEW."submittedAt" <> OLD."submittedAt" THEN
    RAISE EXCEPTION 'An offer''s round and author cannot change' USING ERRCODE = 'check_violation';
  END IF;
  -- Sealed and final once the window closes (Brief §4 step 9).
  IF (NEW."amountGBP", NEW."shareBasisPoints", NEW."proofFileId")
     IS DISTINCT FROM (OLD."amountGBP", OLD."shareBasisPoints", OLD."proofFileId")
     AND NOT (coalesce(round_open, false) AND OLD.status = 'SUBMITTED') THEN
    RAISE EXCEPTION 'An offer can change only while the round is open' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."proofFileId" IS DISTINCT FROM OLD."proofFileId" THEN
    IF NEW."proofStatus" <> (CASE WHEN NEW."proofFileId" IS NULL THEN 'NONE' ELSE 'PENDING' END)::public."CoInvestorProofStatus" THEN
      RAISE EXCEPTION 'A new proof of funds must be checked again' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."proofStatus" <> OLD."proofStatus" THEN
    IF OLD."proofStatus" <> 'PENDING' OR NEW."proofStatus" NOT IN ('APPROVED', 'REJECTED') OR NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW."proofDecidedBy" AND p.role = 'ADMIN' AND p.active
    ) THEN
      RAISE EXCEPTION 'Only an Admin decides an unchecked proof of funds'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'SUBMITTED' AND NEW.status = 'WITHDRAWN' AND coalesce(round_open, false)) OR
      -- Decided only after the round itself was decided or failed.
      (OLD.status = 'SUBMITTED' AND NEW.status IN ('ACCEPTED', 'NOT_CHOSEN') AND round.status <> 'OPEN') OR
      -- An Admin removes an obvious problem, before or after the fill (Brief §4 step 9).
      (OLD.status IN ('SUBMITTED', 'ACCEPTED') AND NEW.status = 'EXCLUDED')
    ) THEN
      RAISE EXCEPTION 'Offer status cannot change from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (NEW."acceptedGBP", NEW."pledgeId") IS DISTINCT FROM (OLD."acceptedGBP", OLD."pledgeId")
     AND NOT (OLD.status = 'SUBMITTED' AND NEW.status = 'ACCEPTED') THEN
    RAISE EXCEPTION 'An accepted amount is fixed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_co_investor_offer_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_co_investor_offer_guard
  BEFORE INSERT OR UPDATE ON public.co_investor_offers
  FOR EACH ROW EXECUTE FUNCTION public.proplink_co_investor_offer_guard();
CREATE TRIGGER proplink_co_investor_offer_no_delete
  BEFORE DELETE ON public.co_investor_offers
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.co_investor_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.co_investor_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.co_investor_rounds FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.co_investor_offers FROM PUBLIC, anon, authenticated;

-- ── Pledges: on a competition-led project, Co-Investors join by offer ────
-- Replaces proplink_project_pledge_guard (20261127040000_lead_first_pledges)
-- with one rule added; everything else is unchanged.

CREATE OR REPLACE FUNCTION public.proplink_project_pledge_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  project public.investor_projects%ROWTYPE;
  live_total BIGINT;
  remaining BIGINT;
  lead_minimum BIGINT;
BEGIN
  -- Serialise every pledge write for this project: concurrent writers queue here.
  SELECT * INTO project FROM public.investor_projects WHERE id = NEW."projectId" FOR UPDATE;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PLEDGED' THEN
      RAISE EXCEPTION 'A pledge starts as an expression of interest' USING ERRCODE = 'check_violation';
    END IF;
    IF project.status <> 'OPEN_FOR_INVESTMENT' OR project."fundingDeadline" < CURRENT_TIMESTAMP THEN
      RAISE EXCEPTION 'This project is not open for pledges' USING ERRCODE = 'check_violation';
    END IF;
    -- KYC gate (constraint 2), enforced in the database as well as the server.
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW."investorId" AND p.role = 'INVESTOR' AND p.active
        AND p."kycStatus" = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'Only active, KYC-approved Investors pledge' USING ERRCODE = 'check_violation';
    END IF;
    SELECT COALESCE(sum("amountGBP"), 0) INTO live_total FROM public.project_pledges
      WHERE "projectId" = NEW."projectId" AND status IN ('PLEDGED', 'BINDING');
    remaining := project."capitalRequiredGBP" - live_total;
    IF NEW."amountGBP" > remaining THEN
      RAISE EXCEPTION 'Pledge exceeds the remaining unfunded amount' USING ERRCODE = 'check_violation';
    END IF;
    -- Minimum pledge, except the final slice may be smaller (it closes the round).
    IF NEW."amountGBP" < project."minimumPledgeGBP" AND NEW."amountGBP" <> remaining THEN
      RAISE EXCEPTION 'Pledge is below the minimum' USING ERRCODE = 'check_violation';
    END IF;
    -- ADR-088: lead-first funding.
    IF NEW."investorId" = project."leadInvestorId" THEN
      lead_minimum := GREATEST((project."capitalRequiredGBP" * 10 + 99) / 100, project."minimumPledgeGBP");
      IF NEW."amountGBP" < LEAST(lead_minimum, remaining) THEN
        RAISE EXCEPTION 'The Lead Investor pledges at least 10%% of the capital' USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.project_pledges lp
      WHERE lp."projectId" = NEW."projectId" AND lp."investorId" = project."leadInvestorId"
        AND lp.status IN ('PLEDGED', 'BINDING')
    ) THEN
      RAISE EXCEPTION 'The Lead Investor pledges first' USING ERRCODE = 'check_violation';
    END IF;
    -- ADR-103: on a project whose Lead won the Lead competition, a
    -- Co-Investor's pledge comes only from their offer accepted in a
    -- Co-Investor round, for exactly the accepted amount.
    IF NEW."investorId" IS DISTINCT FROM project."leadInvestorId" AND EXISTS (
      SELECT 1 FROM public.lead_proposals lpc
      WHERE lpc."projectId" = NEW."projectId" AND lpc.status = 'CONFIRMED'
    ) AND NOT EXISTS (
      SELECT 1 FROM public.co_investor_offers o
      WHERE o."pledgeId" = NEW.id AND o."investorId" = NEW."investorId"
        AND o."projectId" = NEW."projectId" AND o.status = 'ACCEPTED'
        AND o."acceptedGBP" = NEW."amountGBP"
    ) THEN
      RAISE EXCEPTION 'Co-Investors join this project through the Co-Investor round'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."projectId" <> OLD."projectId" OR NEW."investorId" <> OLD."investorId"
     OR NEW."amountGBP" <> OLD."amountGBP" OR NEW."idempotencyKey" <> OLD."idempotencyKey"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A pledge cannot be edited; cancel it and pledge again'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'PLEDGED' AND NEW.status IN ('BINDING', 'CANCELLED', 'RELEASED')) OR
    -- A signed pledge ends only by a recorded project decision (Task 9).
    (OLD.status = 'BINDING' AND NEW.status = 'RELEASED')
  ) THEN
    RAISE EXCEPTION 'Pledge cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('CANCELLED', 'RELEASED') THEN
    RAISE EXCEPTION 'An ended pledge cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_pledge_guard() FROM PUBLIC, anon, authenticated;
