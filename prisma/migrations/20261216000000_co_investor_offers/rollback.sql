-- Rollback for 20261216000000_co_investor_offers. Refuses while any round
-- exists, so no offer or accepted pledge loses its record silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.co_investor_rounds) THEN
    RAISE EXCEPTION 'Co-Investor rounds exist; they are records and block rollback';
  END IF;
END;
$$;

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

DROP TABLE IF EXISTS public.co_investor_offers;
DROP TABLE IF EXISTS public.co_investor_rounds;
DROP FUNCTION IF EXISTS public.proplink_co_investor_offer_guard();
DROP FUNCTION IF EXISTS public.proplink_co_investor_round_guard();
DROP TYPE IF EXISTS public."CoInvestorProofStatus";
DROP TYPE IF EXISTS public."CoInvestorOfferStatus";
DROP TYPE IF EXISTS public."CoInvestorRoundStatus";
