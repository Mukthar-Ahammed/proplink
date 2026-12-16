-- Developer Brief v3.0 §2, §6 (ADR-095): "Applicants have a support chat
-- with Admin", with no subscription. One conversation per application with
-- the PropLink team; text only; never edited or deleted. Additive only.

CREATE TABLE public.solicitor_support_messages (
  id              uuid PRIMARY KEY,
  "applicationId" uuid NOT NULL REFERENCES public.solicitor_applications(id) ON DELETE RESTRICT,
  "authorId"      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "fromAdmin"     boolean NOT NULL,
  body            text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  "createdAt"     timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt"        timestamp(3)
);
CREATE INDEX solicitor_support_messages_thread
  ON public.solicitor_support_messages ("applicationId", "createdAt");
CREATE INDEX solicitor_support_messages_unread
  ON public.solicitor_support_messages ("applicationId") WHERE "readAt" IS NULL AND NOT "fromAdmin";

CREATE OR REPLACE FUNCTION public.proplink_solicitor_support_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."applicationId" <> OLD."applicationId" OR NEW."authorId" <> OLD."authorId"
       OR NEW."fromAdmin" <> OLD."fromAdmin" OR NEW.body <> OLD.body
       OR NEW."createdAt" <> OLD."createdAt"
       OR (OLD."readAt" IS NOT NULL AND NEW."readAt" IS DISTINCT FROM OLD."readAt")
       OR NEW."readAt" IS NULL AND OLD."readAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Support messages are never edited; only the read time is set once'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."fromAdmin" THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."authorId" AND p.role = 'ADMIN' AND p.active
    ) THEN
      RAISE EXCEPTION 'Only an Admin answers for PropLink' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.solicitor_applications a
    WHERE a.id = NEW."applicationId" AND a."profileId" = NEW."authorId"
  ) THEN
    RAISE EXCEPTION 'Only the applicant writes in their support chat'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_support_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER solicitor_support_messages_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_support_messages
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_support_guard();
CREATE TRIGGER solicitor_support_messages_no_delete
  BEFORE DELETE ON public.solicitor_support_messages
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.solicitor_support_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.solicitor_support_messages FROM PUBLIC, anon, authenticated;
