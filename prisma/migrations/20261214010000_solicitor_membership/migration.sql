-- Developer Brief v3.0 §2, §6 (ADR-095): the Solicitor applies in the app,
-- uploads firm documents, publishes a fixed fee schedule and is approved by
-- an Admin; Solicitors join the paying subscription audiences. Additive only.

ALTER TYPE public."SubscriptionAudience" ADD VALUE IF NOT EXISTS 'SOLICITOR';

CREATE TYPE public."SolicitorApplicationStatus" AS ENUM
  ('DRAFT', 'SUBMITTED', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED');
CREATE TYPE public."SolicitorDocumentKind" AS ENUM
  ('SRA_AUTHORISATION', 'INSURANCE_CERTIFICATE', 'FIRM_REGISTRATION', 'OTHER');
CREATE TYPE public."SolicitorFeeScheduleStatus" AS ENUM
  ('SUBMITTED', 'APPROVED', 'REJECTED');
CREATE TYPE public."SolicitorFeeItemKind" AS ENUM ('FEE', 'DISBURSEMENT');

-- One application per Solicitor account.
CREATE TABLE public.solicitor_applications (
  id                  uuid PRIMARY KEY,
  "profileId"         uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE RESTRICT,
  status              public."SolicitorApplicationStatus" NOT NULL DEFAULT 'DRAFT',
  "firmName"          text,
  "sraFirmNumber"     text,
  "sraSolicitorId"    text,
  "officeAddress"     text,
  regions             text[] NOT NULL DEFAULT '{}',
  "experienceYears"   integer,
  "workTypes"         text[] NOT NULL DEFAULT '{}',
  "insurerName"       text,
  "insuranceCoverGBP" bigint,
  "insuranceRenewsOn" date,
  "firmId"            uuid REFERENCES public.solicitor_firms(id) ON DELETE RESTRICT,
  "submittedAt"       timestamp(3),
  "decidedAt"         timestamp(3),
  "decidedBy"         uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "decisionNote"      text,
  "createdAt"         timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         timestamp(3) NOT NULL,
  CONSTRAINT solicitor_applications_values CHECK (
    ("firmName" IS NULL OR char_length("firmName") BETWEEN 2 AND 160)
    AND ("sraFirmNumber" IS NULL OR "sraFirmNumber" ~ '^[0-9]{3,10}$')
    AND ("sraSolicitorId" IS NULL OR "sraSolicitorId" ~ '^[0-9]{3,10}$')
    AND ("officeAddress" IS NULL OR char_length("officeAddress") BETWEEN 5 AND 300)
    AND cardinality(regions) <= 12
    AND cardinality("workTypes") <= 12
    AND ("experienceYears" IS NULL OR "experienceYears" BETWEEN 0 AND 70)
    AND ("insurerName" IS NULL OR char_length("insurerName") BETWEEN 2 AND 120)
    AND ("insuranceCoverGBP" IS NULL OR "insuranceCoverGBP" BETWEEN 100 AND 100000000000)
    AND ("decisionNote" IS NULL OR char_length("decisionNote") <= 1000)
  ),
  CONSTRAINT solicitor_applications_decision CHECK (
    (status IN ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED')) = ("decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL)
    AND (status <> 'APPROVED' OR "firmId" IS NOT NULL)
    AND (status = 'DRAFT' OR "submittedAt" IS NOT NULL)
  )
);
CREATE INDEX solicitor_applications_queue ON public.solicitor_applications (status, "submittedAt");

-- Documents go through the secure upload pipeline; never removed, only hidden.
CREATE TABLE public.solicitor_application_documents (
  id              uuid PRIMARY KEY,
  "applicationId" uuid NOT NULL REFERENCES public.solicitor_applications(id) ON DELETE RESTRICT,
  "fileId"        uuid NOT NULL UNIQUE REFERENCES public.uploaded_files(id) ON DELETE RESTRICT,
  kind            public."SolicitorDocumentKind" NOT NULL,
  "uploadedBy"    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "byAdmin"       boolean NOT NULL DEFAULT false,
  "removedAt"     timestamp(3),
  "createdAt"     timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX solicitor_application_documents_app ON public.solicitor_application_documents ("applicationId");

-- Fee schedule layer 1: dated versions; a submitted version never changes.
CREATE TABLE public.solicitor_fee_schedules (
  id             uuid PRIMARY KEY,
  "profileId"    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  version        integer NOT NULL CHECK (version >= 1),
  status         public."SolicitorFeeScheduleStatus" NOT NULL DEFAULT 'SUBMITTED',
  note           text CHECK (note IS NULL OR char_length(note) <= 1000),
  "submittedAt"  timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt"    timestamp(3),
  "decidedBy"    uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "decisionNote" text CHECK ("decisionNote" IS NULL OR char_length("decisionNote") <= 1000),
  CONSTRAINT solicitor_fee_schedules_decision CHECK (
    (status = 'SUBMITTED') = ("decidedBy" IS NULL AND "decidedAt" IS NULL)
  ),
  UNIQUE ("profileId", version)
);
CREATE INDEX solicitor_fee_schedules_queue ON public.solicitor_fee_schedules (status, "submittedAt");

CREATE TABLE public.solicitor_fee_schedule_items (
  "scheduleId" uuid NOT NULL REFERENCES public.solicitor_fee_schedules(id) ON DELETE RESTRICT,
  position     integer NOT NULL CHECK (position BETWEEN 0 AND 29),
  kind         public."SolicitorFeeItemKind" NOT NULL,
  label        text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 120),
  "amountGBP"  bigint NOT NULL CHECK ("amountGBP" BETWEEN 0 AND 10000000000),
  PRIMARY KEY ("scheduleId", position)
);

-- Guards: decisions only by an active Admin; a schedule's items and figures
-- never change; decided schedules never change again.
CREATE OR REPLACE FUNCTION public.proplink_solicitor_decision_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW."decidedBy" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."decidedBy" AND p.role = 'ADMIN' AND p.active
  ) THEN
    RAISE EXCEPTION 'Only an Admin can decide a solicitor application or fee schedule'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_TABLE_NAME = 'solicitor_fee_schedules' AND TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'SUBMITTED' OR NEW."profileId" <> OLD."profileId"
       OR NEW.version <> OLD.version OR NEW."submittedAt" <> OLD."submittedAt"
       OR NEW.note IS DISTINCT FROM OLD.note THEN
      RAISE EXCEPTION 'A decided or submitted fee schedule cannot be changed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'solicitor_applications' AND TG_OP = 'UPDATE'
     AND OLD.status IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'A decided solicitor application cannot be changed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_decision_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER solicitor_applications_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_applications
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_decision_guard();
CREATE TRIGGER solicitor_fee_schedules_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_fee_schedules
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_decision_guard();
CREATE TRIGGER solicitor_fee_schedules_no_delete
  BEFORE DELETE ON public.solicitor_fee_schedules
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
CREATE TRIGGER solicitor_applications_no_delete
  BEFORE DELETE ON public.solicitor_applications
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
CREATE TRIGGER solicitor_fee_schedule_items_immutable
  BEFORE UPDATE OR DELETE ON public.solicitor_fee_schedule_items
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
CREATE TRIGGER solicitor_application_documents_no_delete
  BEFORE DELETE ON public.solicitor_application_documents
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

-- A document is the applicant's own upload, or an Admin's on their behalf.
CREATE OR REPLACE FUNCTION public.proplink_solicitor_document_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_owner uuid;
  v_applicant uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."fileId" <> OLD."fileId" OR NEW."applicationId" <> OLD."applicationId"
     OR NEW.kind <> OLD.kind OR NEW."uploadedBy" <> OLD."uploadedBy" OR NEW."byAdmin" <> OLD."byAdmin") THEN
    RAISE EXCEPTION 'Only removing a solicitor document is allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT f."ownerId" INTO v_owner FROM public.uploaded_files f WHERE f.id = NEW."fileId";
  SELECT a."profileId" INTO v_applicant FROM public.solicitor_applications a WHERE a.id = NEW."applicationId";
  IF NEW."byAdmin" THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW."uploadedBy" AND p.role = 'ADMIN' AND p.active)
       OR v_owner <> NEW."uploadedBy" THEN
      RAISE EXCEPTION 'An Admin document must be that Admin''s own upload' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF v_owner IS DISTINCT FROM v_applicant OR NEW."uploadedBy" <> v_applicant THEN
    RAISE EXCEPTION 'A solicitor document must be the applicant''s own upload' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_document_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER solicitor_application_documents_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_application_documents
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_document_guard();

-- Server-only, like every other table.
ALTER TABLE public.solicitor_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitor_application_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitor_fee_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitor_fee_schedule_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.solicitor_applications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.solicitor_application_documents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.solicitor_fee_schedules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.solicitor_fee_schedule_items FROM PUBLIC, anon, authenticated;

-- Solicitors apply publicly (Brief v3.0 §3: "Application with firm
-- documents"). The account is a SOLICITOR with no project access until an
-- Admin approves it and appoints it; Agent and Admin stay invite-only.
ALTER TABLE private.auth_signup_intents
  DROP CONSTRAINT auth_signup_intents_self_serve_role;
ALTER TABLE private.auth_signup_intents
  ADD CONSTRAINT auth_signup_intents_self_serve_role
  CHECK (role IN ('LANDLORD', 'INVESTOR', 'BUYER', 'SOLICITOR')) NOT VALID;
