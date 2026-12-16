-- ADR-106 (Brief v3.0 §9, V3-6 task 10): agreement drafting with AI help for
-- the project's Solicitor. A draft starts from a template, is filled from the
-- project's own figures, edited by the Solicitor and approved by them. Only an
-- approved draft has a file, and only that file can become an agreement, so a
-- drafted agreement cannot reach e-signature without the Solicitor's approval.
-- Additive.

CREATE TYPE public."AgreementDraftStatus" AS ENUM ('DRAFT', 'APPROVED', 'DISCARDED');

CREATE TABLE public.agreement_drafts (
  "id"              UUID PRIMARY KEY,
  "projectId"       UUID NOT NULL REFERENCES public.investor_projects("id") ON DELETE RESTRICT,
  "solicitorId"     UUID NOT NULL REFERENCES public.profiles("id") ON DELETE RESTRICT,
  "kind"            public."AgreementKind" NOT NULL,
  "templateKey"     TEXT NOT NULL,
  "templateVersion" INTEGER NOT NULL,
  "aiUsed"          BOOLEAN NOT NULL,
  "aiModel"         TEXT,
  "generatedText"   TEXT NOT NULL,
  "text"            TEXT NOT NULL,
  "flags"           JSONB NOT NULL DEFAULT '[]'::jsonb,
  "status"          public."AgreementDraftStatus" NOT NULL DEFAULT 'DRAFT',
  "approvedAt"      TIMESTAMP(3),
  "fileId"          UUID UNIQUE REFERENCES public.uploaded_files("id") ON DELETE RESTRICT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT agreement_drafts_text_length CHECK (
    char_length("text") BETWEEN 1 AND 60000 AND char_length("generatedText") BETWEEN 1 AND 60000
  ),
  CONSTRAINT agreement_drafts_approved CHECK (
    ("status" = 'APPROVED') = ("approvedAt" IS NOT NULL AND "fileId" IS NOT NULL)
  )
);

CREATE INDEX agreement_drafts_project_idx
  ON public.agreement_drafts ("projectId", "status", "createdAt");

ALTER TABLE public.agreement_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agreement_drafts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.proplink_agreement_draft_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Agreement drafts are kept; discard the draft instead'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'A draft starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" IS DISTINCT FROM OLD."projectId"
     OR NEW."solicitorId" IS DISTINCT FROM OLD."solicitorId"
     OR NEW."kind" IS DISTINCT FROM OLD."kind"
     OR NEW."templateKey" IS DISTINCT FROM OLD."templateKey"
     OR NEW."templateVersion" IS DISTINCT FROM OLD."templateVersion"
     OR NEW."aiUsed" IS DISTINCT FROM OLD."aiUsed"
     OR NEW."aiModel" IS DISTINCT FROM OLD."aiModel"
     OR NEW."generatedText" IS DISTINCT FROM OLD."generatedText"
     OR NEW."flags" IS DISTINCT FROM OLD."flags"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'Only the text and the status of a draft can change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'An approved or discarded draft cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agreement_draft_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER proplink_agreement_draft_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.agreement_drafts
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agreement_draft_guard();

-- Each agreement records whether it came from a draft and whether AI was used.
ALTER TABLE public.project_agreements
  ADD COLUMN "draftId" UUID REFERENCES public.agreement_drafts("id") ON DELETE RESTRICT,
  ADD COLUMN "aiUsed" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX project_agreements_draft_idx ON public.project_agreements ("draftId");

CREATE FUNCTION public.proplink_agreement_from_draft_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_draft public.agreement_drafts%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND (
       NEW."draftId" IS DISTINCT FROM OLD."draftId"
       OR NEW."aiUsed" IS DISTINCT FROM OLD."aiUsed"
       OR NEW."draftFileId" IS DISTINCT FROM OLD."draftFileId") THEN
    RAISE EXCEPTION 'An agreement''s document and drafting record are fixed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  IF NEW."draftId" IS NULL THEN
    IF NEW."aiUsed" THEN
      RAISE EXCEPTION 'AI use is recorded from the draft' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.agreement_drafts d WHERE d."fileId" = NEW."draftFileId") THEN
      RAISE EXCEPTION 'This document came from a draft; prepare the agreement from that draft'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO v_draft FROM public.agreement_drafts d WHERE d."id" = NEW."draftId";
  IF NOT FOUND
     OR v_draft."status" <> 'APPROVED'
     OR v_draft."projectId" <> NEW."projectId"
     OR v_draft."kind" <> NEW."kind"
     OR v_draft."fileId" IS DISTINCT FROM NEW."draftFileId" THEN
    RAISE EXCEPTION 'The Solicitor must approve the draft before it becomes an agreement'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."aiUsed" IS DISTINCT FROM v_draft."aiUsed" THEN
    RAISE EXCEPTION 'AI use is recorded from the draft' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agreement_from_draft_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER proplink_agreement_from_draft_guard
  BEFORE INSERT OR UPDATE ON public.project_agreements
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agreement_from_draft_guard();
