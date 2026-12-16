-- Rollback for 20261126000000_landlord_quick_listing (ADR-083). Drops the
-- short-form columns; the original TRD LL-1 columns and their data stay.
DROP TRIGGER IF EXISTS agent_proposals_address_guard ON public.agent_proposals;
DROP FUNCTION IF EXISTS public.proplink_agent_proposal_address_guard();
ALTER TABLE public.agent_proposals DROP COLUMN IF EXISTS "addressGrandfathered";
ALTER TABLE public.landlord_listings
  DROP CONSTRAINT IF EXISTS landlord_listings_confirmation,
  DROP CONSTRAINT IF EXISTS landlord_listings_coordinates,
  DROP CONSTRAINT IF EXISTS landlord_listings_quick_form,
  DROP COLUMN IF EXISTS "detailsConfirmedAt",
  DROP COLUMN IF EXISTS "textSource",
  DROP COLUMN IF EXISTS "postcodeCheckedAt",
  DROP COLUMN IF EXISTS "longitude",
  DROP COLUMN IF EXISTS "latitude",
  DROP COLUMN IF EXISTS "region",
  DROP COLUMN IF EXISTS "adminDistrict",
  DROP COLUMN IF EXISTS "conditionNote",
  DROP COLUMN IF EXISTS "conditionTags";
DROP TYPE IF EXISTS public."LandlordTextSource";
DROP TYPE IF EXISTS public."LandlordConditionTag";
