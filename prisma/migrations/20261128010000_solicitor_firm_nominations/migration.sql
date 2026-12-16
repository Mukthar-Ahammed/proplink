-- ADR-090: the appointed firm names its own Solicitor. The Admin appoints an
-- approved firm to a project; the firm's contact email gets a single-use,
-- expiring link (token in the URL fragment, only its SHA-256 stored); the
-- firm enters the fee earner's name and work email, which sends the normal
-- Solicitor invitation (ADR-047) or in-app instruction (ADR-086 S2).
-- Additive only: one new enum, one new table, its guard trigger.
-- Rollback: rollback.sql in this directory.

CREATE TYPE public."SolicitorNominationStatus" AS ENUM ('PENDING', 'NOMINATED', 'WITHDRAWN');

CREATE TABLE public.solicitor_nominations (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    -- The address the link went to (the firm's contact email at the time).
    "sentTo" TEXT NOT NULL,
    "status" public."SolicitorNominationStatus" NOT NULL DEFAULT 'PENDING',
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "requestedBy" UUID NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- ADR-086 S3: why the Admin appointed without the Lead Investor's choice.
    "appointedDirectlyReason" TEXT,
    "nominatedAt" TIMESTAMP(3),
    "appointmentId" UUID,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnBy" UUID,
    "withdrawnReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "solicitor_nominations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_nominations_text CHECK (
      "sentTo" = lower(btrim("sentTo")) AND length("sentTo") BETWEEN 3 AND 320 AND
      "tokenHash" ~ '^[0-9a-f]{64}$' AND
      ("appointedDirectlyReason" IS NULL OR
        length(btrim("appointedDirectlyReason")) BETWEEN 3 AND 500) AND
      ("withdrawnReason" IS NULL OR length(btrim("withdrawnReason")) BETWEEN 3 AND 500)
    ),
    CONSTRAINT solicitor_nominations_status_fields CHECK (
      (("status" = 'NOMINATED') = ("nominatedAt" IS NOT NULL AND "appointmentId" IS NOT NULL)) AND
      (("status" = 'WITHDRAWN') = ("withdrawnAt" IS NOT NULL AND "withdrawnBy" IS NOT NULL
        AND "withdrawnReason" IS NOT NULL))
    )
);
CREATE UNIQUE INDEX "solicitor_nominations_tokenHash_key"
  ON public.solicitor_nominations ("tokenHash");
-- One open request per project.
CREATE UNIQUE INDEX "solicitor_nominations_one_open"
  ON public.solicitor_nominations ("projectId") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "solicitor_nominations_appointmentId_key"
  ON public.solicitor_nominations ("appointmentId") WHERE "appointmentId" IS NOT NULL;
CREATE INDEX "solicitor_nominations_firmId_idx" ON public.solicitor_nominations ("firmId");
ALTER TABLE public.solicitor_nominations
  ADD CONSTRAINT "solicitor_nominations_projectId_fkey" FOREIGN KEY ("projectId")
  REFERENCES public.investor_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_nominations
  ADD CONSTRAINT "solicitor_nominations_firmId_fkey" FOREIGN KEY ("firmId")
  REFERENCES public.solicitor_firms(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_nominations
  ADD CONSTRAINT "solicitor_nominations_requestedBy_fkey" FOREIGN KEY ("requestedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_nominations
  ADD CONSTRAINT "solicitor_nominations_withdrawnBy_fkey" FOREIGN KEY ("withdrawnBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_nominations
  ADD CONSTRAINT "solicitor_nominations_appointmentId_fkey" FOREIGN KEY ("appointmentId")
  REFERENCES public.project_solicitors(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_solicitor_nomination_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'A nomination request starts open' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."requestedBy" AND p.role = 'ADMIN'
    ) THEN
      RAISE EXCEPTION 'Admin appoints Solicitor firms' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.solicitor_firms f WHERE f.id = NEW."firmId" AND f.status = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'Only an approved firm is appointed' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'Solicitors are appointed to live projects' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW."firmId" <> OLD."firmId"
     OR NEW."requestedBy" <> OLD."requestedBy" OR NEW."requestedAt" <> OLD."requestedAt"
     OR NEW."appointedDirectlyReason" IS DISTINCT FROM OLD."appointedDirectlyReason" THEN
    RAISE EXCEPTION 'A nomination request''s details cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'A finished nomination request cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'NOMINATED' AND NOT EXISTS (
    SELECT 1 FROM public.project_solicitors s
    WHERE s.id = NEW."appointmentId" AND s."projectId" = NEW."projectId"
      AND s."firmId" = NEW."firmId"
  ) THEN
    RAISE EXCEPTION 'The nominated Solicitor must be from this firm and project'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'WITHDRAWN' AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."withdrawnBy" AND p.role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'Admin withdraws nomination requests' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_nomination_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_solicitor_nomination_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_nominations
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_nomination_guard();
CREATE TRIGGER proplink_solicitor_nomination_no_delete
  BEFORE DELETE ON public.solicitor_nominations
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.solicitor_nominations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.solicitor_nominations FROM PUBLIC, anon, authenticated;
