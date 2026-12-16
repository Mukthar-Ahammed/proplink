-- Developer Brief v3.0 §9 (Confirmed; ADR-096): a chat opens with Admin
-- authorisation. Thread creation in the service now leaves new pairs PENDING
-- (no schema change needed for that). This migration lets the person who
-- asked for a chat leave one opening message while it waits; PropLink sees it
-- when deciding, and it is delivered as the first message on approval (or
-- discarded on refusal). Additive only; threads already open stay open.

ALTER TABLE public.chat_threads
  ADD COLUMN "openingMessage" text,
  ADD COLUMN "openingFrom"    uuid REFERENCES public.profiles(id) ON DELETE RESTRICT;

ALTER TABLE public.chat_threads
  ADD CONSTRAINT chat_threads_opening_message CHECK (
    ("openingMessage" IS NULL) = ("openingFrom" IS NULL)
    AND ("openingMessage" IS NULL OR char_length("openingMessage") BETWEEN 1 AND 4000)
    AND ("openingFrom" IS NULL OR "openingFrom" IN ("participantA", "participantB"))
    -- Only a thread waiting for PropLink holds one.
    AND ("openingMessage" IS NULL OR status = 'PENDING')
  );
