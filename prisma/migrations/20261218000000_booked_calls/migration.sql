-- V3-6 tasks 1-7 (ADR-105; Brief v3.0 §9): booked calls inside a chat, and a
-- log of contact details typed in chat. Additive only.

CREATE TYPE public."ChatCallStatus" AS ENUM ('REQUESTED', 'ACCEPTED', 'DECLINED', 'CANCELLED');

-- ── Booked calls ─────────────────────────────────────────────────────────
-- One person asks for a time; the other accepts, proposes another time or
-- declines. No instant dialling. Joining is recorded per participant; a call
-- counts towards the monthly allowance only when both joined.
CREATE TABLE public.chat_calls (
  "id"                uuid PRIMARY KEY,
  "threadId"          uuid NOT NULL REFERENCES public.chat_threads(id) ON DELETE RESTRICT,
  "requestedBy"       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  -- Who put forward the current time; the other participant answers it.
  "proposedBy"        uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "startsAt"          timestamp(3) NOT NULL,
  "durationMinutes"   integer NOT NULL DEFAULT 30 CHECK ("durationMinutes" IN (15, 30, 45, 60)),
  "status"            public."ChatCallStatus" NOT NULL DEFAULT 'REQUESTED',
  "respondedAt"       timestamp(3),
  "provider"          text,
  "roomRef"           text,
  -- First join by the thread's participant A and participant B.
  "joinedAAt"         timestamp(3),
  "joinedBAt"         timestamp(3),
  -- Null until a participant says whether the call produced a decision.
  "decisionMade"      boolean,
  "decisionMarkedBy"  uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "decisionMarkedAt"  timestamp(3),
  -- The written summary posted to the chat after a decision.
  "summaryMessageId"  uuid UNIQUE REFERENCES public.chat_thread_messages(id) ON DELETE RESTRICT,
  "createdAt"         timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chat_calls_room CHECK (("provider" IS NULL) = ("roomRef" IS NULL)),
  CONSTRAINT chat_calls_decision CHECK (
    ("decisionMade" IS NULL AND "decisionMarkedBy" IS NULL AND "decisionMarkedAt" IS NULL)
    OR ("decisionMade" IS NOT NULL AND "decisionMarkedBy" IS NOT NULL AND "decisionMarkedAt" IS NOT NULL)
  ),
  CONSTRAINT chat_calls_summary CHECK ("summaryMessageId" IS NULL OR "decisionMade" IS TRUE)
);
CREATE INDEX chat_calls_thread ON public.chat_calls ("threadId", "startsAt");
CREATE INDEX chat_calls_counted ON public.chat_calls ("startsAt")
  WHERE "joinedAAt" IS NOT NULL AND "joinedBAt" IS NOT NULL;
-- One request waiting for an answer per chat.
CREATE UNIQUE INDEX chat_calls_one_request ON public.chat_calls ("threadId")
  WHERE "status" = 'REQUESTED';
ALTER TABLE public.chat_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_calls FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.proplink_chat_call_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  thread_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Call records are kept' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT t."participantA", t."participantB", t.status::text AS status
    INTO thread_row FROM public.chat_threads t WHERE t.id = NEW."threadId";

  IF TG_OP = 'INSERT' THEN
    IF NOT FOUND OR thread_row.status <> 'AUTHORIZED' THEN
      RAISE EXCEPTION 'Calls are booked inside an open chat' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."requestedBy" NOT IN (thread_row."participantA", thread_row."participantB")
       OR NEW."proposedBy" <> NEW."requestedBy" THEN
      RAISE EXCEPTION 'Only a participant of the chat requests a call' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'REQUESTED' OR NEW."respondedAt" IS NOT NULL OR NEW."roomRef" IS NOT NULL
       OR NEW."joinedAAt" IS NOT NULL OR NEW."joinedBAt" IS NOT NULL
       OR NEW."decisionMade" IS NOT NULL OR NEW."summaryMessageId" IS NOT NULL THEN
      RAISE EXCEPTION 'A call starts as a request' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."threadId" <> OLD."threadId" OR NEW."requestedBy" <> OLD."requestedBy"
     OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A call''s chat and requester are fixed' USING ERRCODE = 'check_violation';
  END IF;

  -- The time moves only while the request is open, and the proposer is a participant.
  IF NEW."startsAt" <> OLD."startsAt" OR NEW."durationMinutes" <> OLD."durationMinutes"
     OR NEW."proposedBy" <> OLD."proposedBy" THEN
    IF OLD.status <> 'REQUESTED' OR NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION 'The time is fixed once a call is answered' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."proposedBy" NOT IN (thread_row."participantA", thread_row."participantB") THEN
      RAISE EXCEPTION 'Only a participant proposes a time' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'REQUESTED' AND NEW.status IN ('ACCEPTED', 'DECLINED', 'CANCELLED'))
      OR (OLD.status = 'ACCEPTED' AND NEW.status = 'CANCELLED')
    ) THEN
      RAISE EXCEPTION 'A call cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'ACCEPTED' AND NEW."roomRef" IS NULL THEN
      RAISE EXCEPTION 'An accepted call has a room' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'CANCELLED' AND (OLD."joinedAAt" IS NOT NULL OR OLD."joinedBAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'A call that someone joined is not cancelled' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."roomRef" IS DISTINCT FROM OLD."roomRef" OR NEW."provider" IS DISTINCT FROM OLD."provider" THEN
    RAISE EXCEPTION 'The room is set when the call is accepted' USING ERRCODE = 'check_violation';
  END IF;

  -- Joins: recorded once, on an accepted call only.
  IF NEW."joinedAAt" IS DISTINCT FROM OLD."joinedAAt" OR NEW."joinedBAt" IS DISTINCT FROM OLD."joinedBAt" THEN
    IF NEW.status <> 'ACCEPTED'
       OR (OLD."joinedAAt" IS NOT NULL AND NEW."joinedAAt" IS DISTINCT FROM OLD."joinedAAt")
       OR (OLD."joinedBAt" IS NOT NULL AND NEW."joinedBAt" IS DISTINCT FROM OLD."joinedBAt") THEN
      RAISE EXCEPTION 'A join is recorded once, on an accepted call' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- The decision answer and the summary: once each, after both joined.
  IF NEW."decisionMade" IS DISTINCT FROM OLD."decisionMade" THEN
    IF OLD."decisionMade" IS NOT NULL OR NEW."joinedAAt" IS NULL OR NEW."joinedBAt" IS NULL
       OR NEW."decisionMarkedBy" NOT IN (thread_row."participantA", thread_row."participantB") THEN
      RAISE EXCEPTION 'A participant records the decision once, after both joined'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."summaryMessageId" IS DISTINCT FROM OLD."summaryMessageId" THEN
    IF OLD."summaryMessageId" IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.chat_thread_messages m
      WHERE m.id = NEW."summaryMessageId" AND m."threadId" = NEW."threadId"
    ) THEN
      RAISE EXCEPTION 'The summary is one message in the same chat' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_chat_call_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_chat_call_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.chat_calls
  FOR EACH ROW EXECUTE FUNCTION public.proplink_chat_call_guard();

-- ── Contact details typed in chat: logged, never blocked ────────────────
-- Counts only; the message itself stays where it is.
CREATE TABLE public.chat_contact_flags (
  "id"        uuid PRIMARY KEY,
  "threadId"  uuid NOT NULL REFERENCES public.chat_threads(id) ON DELETE RESTRICT,
  "messageId" uuid NOT NULL UNIQUE REFERENCES public.chat_thread_messages(id) ON DELETE RESTRICT,
  "senderId"  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "phones"    integer NOT NULL CHECK ("phones" >= 0),
  "emails"    integer NOT NULL CHECK ("emails" >= 0),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chat_contact_flags_some CHECK ("phones" + "emails" > 0)
);
CREATE INDEX chat_contact_flags_recent ON public.chat_contact_flags ("createdAt");
CREATE INDEX chat_contact_flags_sender ON public.chat_contact_flags ("senderId", "createdAt");
ALTER TABLE public.chat_contact_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_contact_flags FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.proplink_chat_contact_flag_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Contact-detail flags are append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.chat_thread_messages m
    WHERE m.id = NEW."messageId" AND m."threadId" = NEW."threadId" AND m."senderId" = NEW."senderId"
  ) THEN
    RAISE EXCEPTION 'A flag belongs to its message' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_chat_contact_flag_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_chat_contact_flag_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.chat_contact_flags
  FOR EACH ROW EXECUTE FUNCTION public.proplink_chat_contact_flag_guard();
