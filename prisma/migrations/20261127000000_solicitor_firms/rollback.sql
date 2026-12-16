-- Rollback for 20261127000000_solicitor_firms (ADR-086). Restores the
-- appointment guard from 20261119030000 and drops the firm panel. The
-- free-text firm name on each appointment is kept, so nothing is lost.

CREATE OR REPLACE FUNCTION public.proplink_project_solicitor_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'INVITED' OR NEW."profileId" IS NOT NULL THEN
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
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW.email <> OLD.email
     OR NEW."invitedBy" <> OLD."invitedBy" OR NEW."invitedAt" <> OLD."invitedAt"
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
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."profileId" AND p.role = 'SOLICITOR'
  ) THEN
    RAISE EXCEPTION 'The account must be a Solicitor' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."endedBy" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."endedBy" AND p.role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'Admin closes Solicitor accounts' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_solicitor_guard() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.project_solicitors DROP CONSTRAINT IF EXISTS "project_solicitors_firmId_fkey";
DROP INDEX IF EXISTS public."project_solicitors_firmId_idx";
ALTER TABLE public.project_solicitors DROP COLUMN IF EXISTS "firmId";

DROP TRIGGER IF EXISTS proplink_solicitor_firm_no_delete ON public.solicitor_firms;
DROP TRIGGER IF EXISTS proplink_solicitor_firm_guard ON public.solicitor_firms;
DROP FUNCTION IF EXISTS public.proplink_solicitor_firm_guard();
DROP TABLE IF EXISTS public.solicitor_firms;
DROP TYPE IF EXISTS public."SolicitorFirmStatus";
