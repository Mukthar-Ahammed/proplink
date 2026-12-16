-- ADR-107 (Brief v3.0 §9, V3-6 task 9): web push. One row per browser a
-- member has turned notifications on in. Server-only. Additive.
CREATE TABLE public.push_subscriptions (
  "id"         UUID PRIMARY KEY,
  "profileId"  UUID NOT NULL REFERENCES public.profiles("id") ON DELETE CASCADE,
  "endpoint"   TEXT NOT NULL UNIQUE,
  "p256dh"     TEXT NOT NULL,
  "auth"       TEXT NOT NULL,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSentAt" TIMESTAMP(3),
  CONSTRAINT push_subscriptions_lengths CHECK (
    char_length("endpoint") BETWEEN 10 AND 1000
    AND char_length("p256dh") BETWEEN 10 AND 200
    AND char_length("auth") BETWEEN 10 AND 100
  )
);

CREATE INDEX push_subscriptions_profile_idx ON public.push_subscriptions ("profileId");

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_subscriptions FROM PUBLIC, anon, authenticated;
