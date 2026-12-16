-- ADR-083: short Landlord listing form. The Landlord gives the postcode,
-- street, kind, quick condition answers and desired outcome; the server fills
-- the location from the postcode lookup and writes the listing text (AI or a
-- fixed template). Additive only: every new column is nullable or defaulted,
-- so existing listings are untouched. Rollback: rollback.sql.

CREATE TYPE public."LandlordConditionTag" AS ENUM (
  'FULL_REFURBISHMENT', 'ROOF', 'DAMP', 'STRUCTURAL', 'FIRE_OR_FLOOD',
  'ELECTRICS_PLUMBING', 'KITCHEN_BATHROOM', 'LONG_TERM_EMPTY', 'PLANNING_POTENTIAL'
);
CREATE TYPE public."LandlordTextSource" AS ENUM ('AI', 'TEMPLATE', 'LANDLORD');

ALTER TABLE public.landlord_listings
  ADD COLUMN "conditionTags" public."LandlordConditionTag"[] NOT NULL
    DEFAULT ARRAY[]::public."LandlordConditionTag"[],
  ADD COLUMN "conditionNote" TEXT,
  ADD COLUMN "adminDistrict" TEXT,
  ADD COLUMN "region" TEXT,
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "postcodeCheckedAt" TIMESTAMP(3),
  ADD COLUMN "textSource" public."LandlordTextSource",
  ADD COLUMN "detailsConfirmedAt" TIMESTAMP(3);

ALTER TABLE public.landlord_listings
  ADD CONSTRAINT landlord_listings_quick_form CHECK (
    cardinality("conditionTags") <= 9 AND
    ("conditionNote" IS NULL OR length("conditionNote") <= 300) AND
    ("adminDistrict" IS NULL OR length("adminDistrict") <= 100) AND
    ("region" IS NULL OR length("region") <= 100)
  ),
  -- Coordinates come together and fall inside the UK (with a margin).
  ADD CONSTRAINT landlord_listings_coordinates CHECK (
    ("latitude" IS NULL) = ("longitude" IS NULL) AND
    ("latitude" IS NULL OR ("latitude" BETWEEN 49 AND 61 AND "longitude" BETWEEN -9 AND 2.5))
  ),
  -- A submitted listing written after this release carries the confirmation.
  ADD CONSTRAINT landlord_listings_confirmation CHECK (
    "detailsConfirmedAt" IS NULL OR "submittedAt" IS NOT NULL
  );

-- OD-36/OD-37: agents see the full street address and postcode only once the
-- Landlord accepts them (site visits arrive in Phase B; mandates as before).
-- Agents whose proposal was already open when this rule shipped saw the
-- address under the old rule, so they keep it. Marked here, once, at deploy.
ALTER TABLE public.agent_proposals
  ADD COLUMN "addressGrandfathered" BOOLEAN NOT NULL DEFAULT false;
UPDATE public.agent_proposals SET "addressGrandfathered" = true WHERE status = 'SUBMITTED';

-- After this one-off backfill nothing may grant it: new proposals start false
-- and an existing flag can only be cleared, never set.
CREATE OR REPLACE FUNCTION public.proplink_agent_proposal_address_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW."addressGrandfathered"
     AND (TG_OP = 'INSERT' OR NOT OLD."addressGrandfathered") THEN
    RAISE EXCEPTION 'Address access is not granted through proposals'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agent_proposal_address_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER agent_proposals_address_guard
  BEFORE INSERT OR UPDATE ON public.agent_proposals
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agent_proposal_address_guard();
