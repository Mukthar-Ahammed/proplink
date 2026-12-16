-- ADR-086: the approved Solicitor firm panel (OD-41, Phase S1). Admins keep
-- a list of firms checked against the SRA register; a project Solicitor can
-- only be appointed from an APPROVED firm. Existing appointments are linked
-- to a firm record created from their free-text firm name (PENDING, so an
-- Admin must check it before that firm gets another appointment).
-- Additive only: one new table, one new column, and the appointment guard
-- replaced by a version with the firm rules added.
-- Rollback: rollback.sql in this directory.

CREATE TYPE public."SolicitorFirmStatus" AS ENUM ('PENDING', 'APPROVED', 'SUSPENDED', 'REMOVED');

CREATE TABLE public.solicitor_firms (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sraNumber" TEXT,
    "officeAddress" TEXT,
    "contactEmail" TEXT,
    "status" public."SolicitorFirmStatus" NOT NULL DEFAULT 'PENDING',
    "checkedAt" TIMESTAMP(3),
    "checkedBy" UUID,
    "checkNote" TEXT,
    "insuranceRenewsOn" DATE,
    "statusReason" TEXT,
    "statusChangedAt" TIMESTAMP(3),
    "statusChangedBy" UUID,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "solicitor_firms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_firms_text CHECK (
      length(btrim("name")) BETWEEN 2 AND 200 AND
      ("sraNumber" IS NULL OR "sraNumber" ~ '^[0-9]{4,8}$') AND
      ("officeAddress" IS NULL OR length(btrim("officeAddress")) BETWEEN 5 AND 300) AND
      ("contactEmail" IS NULL OR (
        "contactEmail" = lower(btrim("contactEmail")) AND
        length("contactEmail") BETWEEN 3 AND 320)) AND
      ("checkNote" IS NULL OR length(btrim("checkNote")) BETWEEN 3 AND 1000) AND
      ("statusReason" IS NULL OR length(btrim("statusReason")) BETWEEN 3 AND 500)
    ),
    -- An approved firm has an SRA number and a recorded check; a suspended
    -- or removed firm has a recorded reason.
    CONSTRAINT solicitor_firms_status_fields CHECK (
      ("status" <> 'APPROVED' OR
        ("sraNumber" IS NOT NULL AND "checkedAt" IS NOT NULL AND
         "checkedBy" IS NOT NULL AND "checkNote" IS NOT NULL)) AND
      ("status" NOT IN ('SUSPENDED', 'REMOVED') OR
        ("statusReason" IS NOT NULL AND "statusChangedAt" IS NOT NULL AND
         "statusChangedBy" IS NOT NULL)) AND
      (("checkedAt" IS NULL) = ("checkedBy" IS NULL)) AND
      (("statusChangedAt" IS NULL) = ("statusChangedBy" IS NULL))
    )
);
-- One firm record per SRA number.
CREATE UNIQUE INDEX "solicitor_firms_sraNumber_key"
  ON public.solicitor_firms ("sraNumber") WHERE "sraNumber" IS NOT NULL;
CREATE INDEX "solicitor_firms_status_idx" ON public.solicitor_firms ("status");
ALTER TABLE public.solicitor_firms
  ADD CONSTRAINT "solicitor_firms_checkedBy_fkey" FOREIGN KEY ("checkedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_firms
  ADD CONSTRAINT "solicitor_firms_statusChangedBy_fkey" FOREIGN KEY ("statusChangedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_firms
  ADD CONSTRAINT "solicitor_firms_createdBy_fkey" FOREIGN KEY ("createdBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_solicitor_firm_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'A firm starts unchecked' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."createdBy" AND p.role = 'ADMIN'
    ) THEN
      RAISE EXCEPTION 'Admin adds Solicitor firms' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Who added a firm cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'REMOVED' THEN
    RAISE EXCEPTION 'A removed firm cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REMOVED')) OR
    (OLD.status = 'APPROVED' AND NEW.status IN ('PENDING', 'SUSPENDED', 'REMOVED')) OR
    (OLD.status = 'SUSPENDED' AND NEW.status IN ('APPROVED', 'REMOVED'))
  ) THEN
    RAISE EXCEPTION 'Firm cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- A new SRA number needs a fresh check.
  IF NEW."sraNumber" IS DISTINCT FROM OLD."sraNumber" AND NEW.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A changed SRA number must be checked again' USING ERRCODE = 'check_violation';
  END IF;
  -- Approving (or reinstating) records a new check.
  IF NEW.status = 'APPROVED' AND OLD.status <> 'APPROVED'
     AND NEW."checkedAt" IS NOT DISTINCT FROM OLD."checkedAt" THEN
    RAISE EXCEPTION 'Approving a firm records a new check' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."checkedBy" IS DISTINCT FROM OLD."checkedBy" AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."checkedBy" AND p.role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'Admin checks Solicitor firms' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."statusChangedBy" IS DISTINCT FROM OLD."statusChangedBy" AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."statusChangedBy" AND p.role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'Admin suspends or removes Solicitor firms' USING ERRCODE = 'check_violation';
  END IF;
  -- A firm with a live appointment cannot be removed (suspend it and
  -- replace the Solicitor first).
  IF NEW.status = 'REMOVED' AND EXISTS (
    SELECT 1 FROM public.project_solicitors s
    WHERE s."firmId" = NEW.id AND s.status IN ('INVITED', 'ACTIVE')
  ) THEN
    RAISE EXCEPTION 'This firm still has a live appointment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_firm_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_solicitor_firm_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_firms
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_firm_guard();
CREATE TRIGGER proplink_solicitor_firm_no_delete
  BEFORE DELETE ON public.solicitor_firms
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.solicitor_firms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.solicitor_firms FROM PUBLIC, anon, authenticated;

-- ── Appointments belong to a firm ──────────────────────────────────────

ALTER TABLE public.project_solicitors ADD COLUMN "firmId" UUID;

-- Backfill: one PENDING firm per distinct free-text firm name, added by the
-- Admin who first appointed from it. The appointment guard is paused only
-- for this one-off link (closed appointments otherwise refuse any change).
INSERT INTO public.solicitor_firms (id, name, "createdBy", "createdAt", "updatedAt")
SELECT gen_random_uuid(), firsts.name, firsts."invitedBy", firsts."invitedAt", now()
FROM (
  SELECT DISTINCT ON (lower(btrim(s.firm)))
    btrim(s.firm) AS name, s."invitedBy", s."invitedAt"
  FROM public.project_solicitors s
  ORDER BY lower(btrim(s.firm)), s."invitedAt"
) AS firsts;

ALTER TABLE public.project_solicitors DISABLE TRIGGER proplink_project_solicitor_guard;
UPDATE public.project_solicitors s
SET "firmId" = f.id
FROM public.solicitor_firms f
WHERE lower(btrim(f.name)) = lower(btrim(s.firm));
ALTER TABLE public.project_solicitors ENABLE TRIGGER proplink_project_solicitor_guard;

ALTER TABLE public.project_solicitors ALTER COLUMN "firmId" SET NOT NULL;
CREATE INDEX "project_solicitors_firmId_idx" ON public.project_solicitors ("firmId");
ALTER TABLE public.project_solicitors
  ADD CONSTRAINT "project_solicitors_firmId_fkey" FOREIGN KEY ("firmId")
  REFERENCES public.solicitor_firms(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- The appointment guard: unchanged from 20261119030000 except the firm
-- rules (an appointment is made from an APPROVED firm, takes that firm's
-- name, never moves firm, and is accepted only while the firm is APPROVED).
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
