-- Rollback for 20261214040000_lead_competition. Restores the original project
-- guard (Lead only from an approved nomination). Refuses if a project's Lead
-- came from a competition, since the restored rule could not explain it.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM public.lead_proposals WHERE status = 'CONFIRMED') THEN
    RAISE EXCEPTION 'A project has a Lead chosen by competition; roll back by hand';
  END IF;
END $do$;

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
  IF OLD."leadInvestorId" IS NULL AND NEW."leadInvestorId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.project_lead_nominations n
    WHERE n."projectId" = NEW.id AND n."investorId" = NEW."leadInvestorId"
      AND n.status = 'APPROVED'
  ) THEN
    RAISE EXCEPTION 'The Lead comes from an Admin-approved nomination'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status THEN
    NEW."statusChangedAt" := CURRENT_TIMESTAMP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TABLE IF EXISTS public.lead_proposals CASCADE;
DROP TABLE IF EXISTS public.lead_competitions CASCADE;
DROP FUNCTION IF EXISTS public.proplink_lead_proposal_guard();
DROP FUNCTION IF EXISTS public.proplink_lead_competition_guard();
DROP TYPE IF EXISTS public."LeadProofStatus";
DROP TYPE IF EXISTS public."LeadProposalStatus";
DROP TYPE IF EXISTS public."LeadCompetitionStatus";
