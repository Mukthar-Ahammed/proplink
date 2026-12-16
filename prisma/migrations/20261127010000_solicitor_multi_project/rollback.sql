-- Rollback for 20261127010000_solicitor_multi_project (ADR-086 Phase S2).
-- Returns to one project per Solicitor login. Refuses (and changes
-- nothing) while any login holds more than one appointment: close or revoke
-- the extra appointments first. Pending in-app instructions to existing
-- accounts are revoked, because the old rules cannot represent them.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.project_solicitors
    WHERE "profileId" IS NOT NULL AND status IN ('ACTIVE', 'CLOSED')
    GROUP BY "profileId" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'A Solicitor login holds several appointments; end the extra ones before rolling back';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.proplink_solicitor_project()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s."projectId" FROM public.project_solicitors s
  JOIN public.profiles p ON p.id = s."profileId"
  WHERE s."profileId" = auth.uid() AND s.status = 'ACTIVE'
    AND p.role = 'SOLICITOR' AND p.active
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_project() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.proplink_solicitor_project() TO authenticated;

DROP POLICY IF EXISTS proplink_solicitor_reads_project ON public.investor_projects;
CREATE POLICY proplink_solicitor_reads_project ON public.investor_projects
  FOR SELECT TO authenticated USING (id = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_pledges ON public.project_pledges;
CREATE POLICY proplink_solicitor_reads_pledges ON public.project_pledges
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_agreements ON public.project_agreements;
CREATE POLICY proplink_solicitor_reads_agreements ON public.project_agreements
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_funds ON public.project_fund_statuses;
CREATE POLICY proplink_solicitor_reads_funds ON public.project_fund_statuses
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_costs ON public.project_costs;
CREATE POLICY proplink_solicitor_reads_costs ON public.project_costs
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_milestones ON public.project_milestones;
CREATE POLICY proplink_solicitor_reads_milestones ON public.project_milestones
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_updates ON public.project_updates;
CREATE POLICY proplink_solicitor_reads_updates ON public.project_updates
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_changes ON public.project_changes;
CREATE POLICY proplink_solicitor_reads_changes ON public.project_changes
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_sales ON public.project_sales;
CREATE POLICY proplink_solicitor_reads_sales ON public.project_sales
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_ledger ON public.distribution_ledger;
CREATE POLICY proplink_solicitor_reads_ledger ON public.distribution_ledger
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_corrections ON public.ledger_corrections;
CREATE POLICY proplink_solicitor_reads_corrections ON public.ledger_corrections
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_decisions ON public.project_decisions;
CREATE POLICY proplink_solicitor_reads_decisions ON public.project_decisions
  FOR SELECT TO authenticated USING ("projectId" = public.proplink_solicitor_project());
DROP POLICY IF EXISTS proplink_solicitor_reads_agreement_parties ON public.agreement_parties;
CREATE POLICY proplink_solicitor_reads_agreement_parties ON public.agreement_parties
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.project_agreements a
    WHERE a.id = "agreementId" AND a."projectId" = public.proplink_solicitor_project()
  ));
DROP FUNCTION IF EXISTS public.proplink_is_project_solicitor(UUID);

-- Pending instructions to existing accounts cannot exist under the old rules.
ALTER TABLE public.project_solicitors DISABLE TRIGGER proplink_project_solicitor_guard;
UPDATE public.project_solicitors
SET status = 'REVOKED', "profileId" = NULL, "endedAt" = now(), "endedBy" = "invitedBy",
    "endedReason" = 'Withdrawn when multi-project Solicitor accounts were rolled back',
    "updatedAt" = now()
WHERE status = 'INVITED' AND "profileId" IS NOT NULL;
UPDATE public.project_solicitors
SET "profileId" = NULL
WHERE status = 'REVOKED' AND "acceptedAt" IS NULL AND "profileId" IS NOT NULL;
UPDATE public.project_solicitors
SET "tokenHash" = md5(random()::text || id::text) || md5(id::text || random()::text)
WHERE "tokenHash" IS NULL;
ALTER TABLE public.project_solicitors ENABLE TRIGGER proplink_project_solicitor_guard;

ALTER TABLE public.project_solicitors DROP CONSTRAINT project_solicitors_fields;
ALTER TABLE public.project_solicitors ADD CONSTRAINT project_solicitors_fields CHECK (
  (("status" = 'INVITED') = ("profileId" IS NULL) OR "status" = 'REVOKED') AND
  (("profileId" IS NULL) = ("acceptedAt" IS NULL)) AND
  (("status" IN ('CLOSED', 'REVOKED')) = ("endedAt" IS NOT NULL)) AND
  (("endedAt" IS NULL) = ("endedBy" IS NULL))
);
ALTER TABLE public.project_solicitors ALTER COLUMN "tokenHash" SET NOT NULL;
DROP INDEX IF EXISTS public."project_solicitors_profileId_idx";
CREATE UNIQUE INDEX "project_solicitors_profileId_key"
  ON public.project_solicitors ("profileId") WHERE "profileId" IS NOT NULL;

-- The appointment guard as of 20261127000000_solicitor_firms.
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
    SELECT f.name INTO v_firm_name
    FROM public.solicitor_firms f
    WHERE f.id = NEW."firmId" AND f.status = 'APPROVED';
    IF v_firm_name IS NULL THEN
      RAISE EXCEPTION 'Solicitors are appointed from an approved firm' USING ERRCODE = 'check_violation';
    END IF;
    NEW.firm := v_firm_name;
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
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."profileId" AND p.role = 'SOLICITOR'
  ) THEN
    RAISE EXCEPTION 'The account must be a Solicitor' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'INVITED' AND NEW.status = 'ACTIVE' AND NOT EXISTS (
    SELECT 1 FROM public.solicitor_firms f WHERE f.id = NEW."firmId" AND f.status = 'APPROVED'
  ) THEN
    RAISE EXCEPTION 'This firm is not approved at the moment' USING ERRCODE = 'check_violation';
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
