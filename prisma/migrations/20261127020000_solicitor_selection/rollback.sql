-- Rollback for 20261127020000_solicitor_selection (ADR-086 Phase S3).
-- Restores the appointment guard from 20261127010000 and drops the Lead
-- Investor's choices, the Solicitor's confirmation and the fee quote.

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
  IF OLD.status = 'INVITED' AND NEW.status = 'ACTIVE' THEN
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

ALTER TABLE public.project_solicitors DROP CONSTRAINT IF EXISTS project_solicitors_quote;
ALTER TABLE public.project_solicitors
  DROP COLUMN IF EXISTS "conflictConfirmedAt",
  DROP COLUMN IF EXISTS "feeQuoteGBP",
  DROP COLUMN IF EXISTS "feeQuoteNote",
  DROP COLUMN IF EXISTS "appointedDirectlyReason";

DROP TRIGGER IF EXISTS proplink_solicitor_selection_no_delete ON public.solicitor_selections;
DROP TRIGGER IF EXISTS proplink_solicitor_selection_guard ON public.solicitor_selections;
DROP FUNCTION IF EXISTS public.proplink_solicitor_selection_guard();
DROP TABLE IF EXISTS public.solicitor_selections;
DROP TYPE IF EXISTS public."SolicitorAgentResponse";
DROP TYPE IF EXISTS public."SolicitorSelectionStatus";
