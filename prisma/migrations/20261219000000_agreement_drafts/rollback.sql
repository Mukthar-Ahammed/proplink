-- Rollback for 20261219000000_agreement_drafts (ADR-106). Refuses while
-- drafts exist, so no drafting record is lost silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.agreement_drafts) THEN
    RAISE EXCEPTION 'Agreement drafts exist; export them before rolling back';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS proplink_agreement_from_draft_guard ON public.project_agreements;
DROP FUNCTION IF EXISTS public.proplink_agreement_from_draft_guard();
DROP INDEX IF EXISTS public.project_agreements_draft_idx;
ALTER TABLE public.project_agreements
  DROP COLUMN IF EXISTS "draftId",
  DROP COLUMN IF EXISTS "aiUsed";

DROP TRIGGER IF EXISTS proplink_agreement_draft_guard ON public.agreement_drafts;
DROP FUNCTION IF EXISTS public.proplink_agreement_draft_guard();
DROP TABLE IF EXISTS public.agreement_drafts;
DROP TYPE IF EXISTS public."AgreementDraftStatus";
