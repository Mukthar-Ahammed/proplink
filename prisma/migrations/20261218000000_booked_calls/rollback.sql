-- Rollback for 20261218000000_booked_calls (ADR-105). Refuses while call
-- records or contact-detail flags exist, so no record is lost silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.chat_calls)
     OR EXISTS (SELECT 1 FROM public.chat_contact_flags) THEN
    RAISE EXCEPTION 'Call records or contact-detail flags exist; export them before rolling back';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS proplink_chat_contact_flag_guard ON public.chat_contact_flags;
DROP FUNCTION IF EXISTS public.proplink_chat_contact_flag_guard();
DROP TABLE IF EXISTS public.chat_contact_flags;

DROP TRIGGER IF EXISTS proplink_chat_call_guard ON public.chat_calls;
DROP FUNCTION IF EXISTS public.proplink_chat_call_guard();
DROP TABLE IF EXISTS public.chat_calls;

DROP TYPE IF EXISTS public."ChatCallStatus";
