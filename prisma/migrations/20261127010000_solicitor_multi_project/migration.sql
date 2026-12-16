-- ADR-086 Phase S2 (OD-41, OD-43): one Solicitor login per person, across
-- projects. A Solicitor who already has a PropLink account is offered a new
-- project in the app (an "instruction": an INVITED appointment that already
-- names their profile and has no email link); a new person still gets the
-- single-use invitation link. Still one live Solicitor per project, and a
-- person always works for the same firm. Access is per appointment: a
-- Solicitor reads only the projects they are ACTIVE on, and colleagues at
-- the firm see nothing. Additive in effect: one unique index and one check
-- constraint are relaxed and replaced, the token becomes optional, and the
-- Solicitor RLS policies move to a per-project test.
-- Rollback: rollback.sql in this directory.

-- ── Appointments ────────────────────────────────────────────────────────

-- A login may now hold several appointments (one per project).
DROP INDEX IF EXISTS public."project_solicitors_profileId_key";
CREATE INDEX "project_solicitors_profileId_idx"
  ON public.project_solicitors ("profileId") WHERE "profileId" IS NOT NULL;
-- One live Solicitor per project stays (project_solicitors_one_per_project).

-- An instruction to an existing account has no email link.
ALTER TABLE public.project_solicitors ALTER COLUMN "tokenHash" DROP NOT NULL;

ALTER TABLE public.project_solicitors DROP CONSTRAINT project_solicitors_fields;
ALTER TABLE public.project_solicitors ADD CONSTRAINT project_solicitors_fields CHECK (
  -- Working or finished appointments name the person.
  ("status" NOT IN ('ACTIVE', 'CLOSED') OR "profileId" IS NOT NULL) AND
  -- A new person's invitation has a link; an existing person's has none.
  (("profileId" IS NULL) = ("tokenHash" IS NOT NULL) OR "status" <> 'INVITED') AND
  (("acceptedAt" IS NOT NULL) = ("status" IN ('ACTIVE', 'CLOSED'))) AND
  (("status" IN ('CLOSED', 'REVOKED')) = ("endedAt" IS NOT NULL)) AND
  (("endedAt" IS NULL) = ("endedBy" IS NULL))
);

-- The appointment guard: as in 20261127000000, plus
--  * an instruction to an existing account (INSERT with "profileId") must
--    name an active SOLICITOR profile and the person's own firm;
--  * a person never works for two firms (checked under a lock on the
--    profile when an appointment is offered and when it becomes ACTIVE);
--  * the invited person may decline their own instruction (REVOKED, ended
--    by themselves); every other ending is by an Admin.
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

-- ── Row-level security: per project ─────────────────────────────────────

-- True when the signed-in Solicitor is ACTIVE on this project.
CREATE OR REPLACE FUNCTION public.proplink_is_project_solicitor(p_project UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.project_solicitors s
    JOIN public.profiles p ON p.id = s."profileId"
    WHERE s."profileId" = auth.uid() AND s."projectId" = p_project
      AND s.status = 'ACTIVE' AND p.role = 'SOLICITOR' AND p.active
  );
$$;
REVOKE ALL ON FUNCTION public.proplink_is_project_solicitor(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.proplink_is_project_solicitor(UUID) TO authenticated;

DROP POLICY proplink_solicitor_reads_project ON public.investor_projects;
CREATE POLICY proplink_solicitor_reads_project ON public.investor_projects
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor(id));
DROP POLICY proplink_solicitor_reads_pledges ON public.project_pledges;
CREATE POLICY proplink_solicitor_reads_pledges ON public.project_pledges
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_agreements ON public.project_agreements;
CREATE POLICY proplink_solicitor_reads_agreements ON public.project_agreements
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_agreement_parties ON public.agreement_parties;
CREATE POLICY proplink_solicitor_reads_agreement_parties ON public.agreement_parties
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.project_agreements a
    WHERE a.id = "agreementId" AND public.proplink_is_project_solicitor(a."projectId")
  ));
DROP POLICY proplink_solicitor_reads_funds ON public.project_fund_statuses;
CREATE POLICY proplink_solicitor_reads_funds ON public.project_fund_statuses
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_costs ON public.project_costs;
CREATE POLICY proplink_solicitor_reads_costs ON public.project_costs
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_milestones ON public.project_milestones;
CREATE POLICY proplink_solicitor_reads_milestones ON public.project_milestones
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_updates ON public.project_updates;
CREATE POLICY proplink_solicitor_reads_updates ON public.project_updates
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_changes ON public.project_changes;
CREATE POLICY proplink_solicitor_reads_changes ON public.project_changes
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_sales ON public.project_sales;
CREATE POLICY proplink_solicitor_reads_sales ON public.project_sales
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_ledger ON public.distribution_ledger;
CREATE POLICY proplink_solicitor_reads_ledger ON public.distribution_ledger
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_corrections ON public.ledger_corrections;
CREATE POLICY proplink_solicitor_reads_corrections ON public.ledger_corrections
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));
DROP POLICY proplink_solicitor_reads_decisions ON public.project_decisions;
CREATE POLICY proplink_solicitor_reads_decisions ON public.project_decisions
  FOR SELECT TO authenticated USING (public.proplink_is_project_solicitor("projectId"));

-- The single-project helper has no users left.
DROP FUNCTION public.proplink_solicitor_project();
