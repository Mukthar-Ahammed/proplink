-- ADR-084: Agent site visits (OD-36, OD-39). A verified Agent proposes one to
-- three times; the Landlord accepts one (that Agent then sees the full
-- address) or declines; the Agent marks the visit done; the Landlord may
-- dispute within the window and an Admin decides. Additive only.
-- Rollback: rollback.sql in this directory.

CREATE TYPE public."SiteVisitStatus" AS ENUM (
  'REQUESTED', 'CONFIRMED', 'DECLINED', 'CANCELLED', 'EXPIRED',
  'COMPLETED', 'DISPUTED', 'NO_SHOW'
);

CREATE TABLE public.site_visits (
    "id" UUID NOT NULL,
    "listingId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "status" public."SiteVisitStatus" NOT NULL DEFAULT 'REQUESTED',
    "proposedSlots" TIMESTAMP(3)[] NOT NULL,
    "confirmedSlot" TIMESTAMP(3),
    "agentMessage" TEXT,
    "accessNotes" TEXT,
    "responseReason" TEXT,
    "respondedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" UUID,
    "completedAt" TIMESTAMP(3),
    "disputedAt" TIMESTAMP(3),
    "disputeReason" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" UUID,
    "resolution" TEXT,
    "reminderSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "site_visits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT site_visits_slots CHECK (
      cardinality("proposedSlots") BETWEEN 1 AND 3 AND
      array_position("proposedSlots", NULL) IS NULL AND
      ("confirmedSlot" IS NULL OR "confirmedSlot" = ANY ("proposedSlots"))
    ),
    CONSTRAINT site_visits_lengths CHECK (
      ("agentMessage" IS NULL OR length("agentMessage") <= 500) AND
      ("accessNotes" IS NULL OR length("accessNotes") <= 500) AND
      ("responseReason" IS NULL OR length("responseReason") <= 500) AND
      ("disputeReason" IS NULL OR length("disputeReason") BETWEEN 10 AND 1000) AND
      ("resolution" IS NULL OR length("resolution") BETWEEN 10 AND 1000)
    ),
    -- Each status carries the fields that prove how it got there.
    CONSTRAINT site_visits_status_fields CHECK (
      ("status" NOT IN ('CONFIRMED', 'COMPLETED', 'DISPUTED', 'NO_SHOW')
        OR ("confirmedSlot" IS NOT NULL AND "respondedAt" IS NOT NULL)) AND
      ("status" <> 'DECLINED' OR "respondedAt" IS NOT NULL) AND
      (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL)) AND
      ("status" NOT IN ('COMPLETED', 'DISPUTED', 'NO_SHOW') OR "completedAt" IS NOT NULL) AND
      ("status" NOT IN ('DISPUTED', 'NO_SHOW')
        OR ("disputedAt" IS NOT NULL AND "disputeReason" IS NOT NULL)) AND
      ("status" <> 'NO_SHOW' OR ("resolvedAt" IS NOT NULL AND "resolvedBy" IS NOT NULL))
    )
);
-- One open visit per Agent per listing.
CREATE UNIQUE INDEX site_visits_one_open
  ON public.site_visits ("listingId", "agentId")
  WHERE "status" IN ('REQUESTED', 'CONFIRMED');
CREATE INDEX "site_visits_listingId_status_idx" ON public.site_visits ("listingId", "status");
CREATE INDEX "site_visits_agentId_status_idx" ON public.site_visits ("agentId", "status");
CREATE INDEX "site_visits_status_confirmedSlot_idx"
  ON public.site_visits ("status", "confirmedSlot");
ALTER TABLE public.site_visits
  ADD CONSTRAINT "site_visits_listingId_fkey" FOREIGN KEY ("listingId")
  REFERENCES public.landlord_listings(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.site_visits
  ADD CONSTRAINT "site_visits_agentId_fkey" FOREIGN KEY ("agentId")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.site_visits
  ADD CONSTRAINT "site_visits_cancelledBy_fkey" FOREIGN KEY ("cancelledBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.site_visits
  ADD CONSTRAINT "site_visits_resolvedBy_fkey" FOREIGN KEY ("resolvedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public.site_visit_settings (
    "id" INTEGER NOT NULL DEFAULT 1,
    "maxOpenPerListing" INTEGER NOT NULL DEFAULT 5,
    "maxOpenPerAgent" INTEGER NOT NULL DEFAULT 10,
    "minNoticeHours" INTEGER NOT NULL DEFAULT 24,
    "maxDaysAhead" INTEGER NOT NULL DEFAULT 30,
    "disputeWindowHours" INTEGER NOT NULL DEFAULT 72,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" UUID,
    CONSTRAINT "site_visit_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT site_visit_settings_single CHECK ("id" = 1),
    CONSTRAINT site_visit_settings_ranges CHECK (
      "maxOpenPerListing" BETWEEN 1 AND 20 AND
      "maxOpenPerAgent" BETWEEN 1 AND 50 AND
      "minNoticeHours" BETWEEN 1 AND 168 AND
      "maxDaysAhead" BETWEEN 1 AND 90 AND
      "disputeWindowHours" BETWEEN 24 AND 336
    )
);
INSERT INTO public.site_visit_settings ("id") VALUES (1);

-- Who may do what, enforced below the application as well (ADR-084).
CREATE OR REPLACE FUNCTION public.proplink_site_visit_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  settings public.site_visit_settings%ROWTYPE;
  open_count INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND (
       NEW."listingId" <> OLD."listingId" OR NEW."agentId" <> OLD."agentId" OR
       NEW."proposedSlots" <> OLD."proposedSlots" OR NEW."createdAt" <> OLD."createdAt"
     ) THEN
    RAISE EXCEPTION 'A visit''s listing, agent and proposed times cannot change'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION 'A visit starts as a request' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."agentId" AND p.role = 'AGENT'
    ) THEN
      RAISE EXCEPTION 'Only Agents request visits' USING ERRCODE = 'check_violation';
    END IF;
    -- Serialise requests per listing and per Agent so the caps hold under races.
    PERFORM 1 FROM public.landlord_listings l WHERE l.id = NEW."listingId" FOR UPDATE;
    PERFORM 1 FROM public.profiles p WHERE p.id = NEW."agentId" FOR UPDATE;
    SELECT * INTO settings FROM public.site_visit_settings WHERE id = 1;
    SELECT count(*) INTO open_count FROM public.site_visits v
      WHERE v."listingId" = NEW."listingId" AND v.status IN ('REQUESTED', 'CONFIRMED');
    IF open_count >= COALESCE(settings."maxOpenPerListing", 5) THEN
      RAISE EXCEPTION 'This property has the maximum number of open visits'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) INTO open_count FROM public.site_visits v
      WHERE v."agentId" = NEW."agentId" AND v.status IN ('REQUESTED', 'CONFIRMED');
    IF open_count >= COALESCE(settings."maxOpenPerAgent", 10) THEN
      RAISE EXCEPTION 'You have the maximum number of open visit requests'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status AND NOT (
       (OLD.status = 'REQUESTED' AND NEW.status IN ('CONFIRMED', 'DECLINED', 'CANCELLED', 'EXPIRED')) OR
       (OLD.status = 'CONFIRMED' AND NEW.status IN ('COMPLETED', 'CANCELLED', 'EXPIRED')) OR
       (OLD.status = 'COMPLETED' AND NEW.status = 'DISPUTED') OR
       (OLD.status = 'DISPUTED' AND NEW.status IN ('COMPLETED', 'NO_SHOW'))
     ) THEN
    RAISE EXCEPTION 'A visit cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- Requesting or confirming needs the listing in the pool: approved, with no
  -- offered or active mandate.
  IF NEW.status IN ('REQUESTED', 'CONFIRMED')
     AND (TG_OP = 'INSERT' OR NEW.status <> OLD.status)
     AND NOT EXISTS (
       SELECT 1 FROM public.landlord_listings l
       WHERE l.id = NEW."listingId" AND l.status = 'APPROVED'
         AND NOT EXISTS (
           SELECT 1 FROM public.mandates m
           WHERE m."listingId" = l.id AND m.status IN ('OFFERED', 'ACTIVE')
         )
     ) THEN
    RAISE EXCEPTION 'This listing is not open to visits' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."resolvedBy" IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW."resolvedBy" IS DISTINCT FROM OLD."resolvedBy")
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p WHERE p.id = NEW."resolvedBy" AND p.role = 'ADMIN'
     ) THEN
    RAISE EXCEPTION 'Only an Admin resolves a visit dispute' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_site_visit_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER site_visits_guard
  BEFORE INSERT OR UPDATE ON public.site_visits
  FOR EACH ROW EXECUTE FUNCTION public.proplink_site_visit_guard();

-- Private like the listings themselves: server-only, no Data API access.
ALTER TABLE public.site_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_visit_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.site_visits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.site_visit_settings FROM PUBLIC, anon, authenticated;
