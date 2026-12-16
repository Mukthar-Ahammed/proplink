-- Rollback for 20261214000000_price_agreement_and_future_vision (ADR-093).
-- Drops price agreements, valuation-gap alerts, budget items, comparables and
-- the new report and listing columns.
DROP TRIGGER IF EXISTS listing_price_agreements_immutable ON public.listing_price_agreements;
DROP FUNCTION IF EXISTS public.proplink_price_agreement_immutable();
DROP TABLE IF EXISTS public.valuation_gap_alerts;
DROP TABLE IF EXISTS public.listing_price_agreements;
DROP TABLE IF EXISTS public.agent_report_comparables;
DROP TABLE IF EXISTS public.agent_report_budget_items;
DROP TYPE IF EXISTS public."RicsValuationResponse";
DROP TYPE IF EXISTS public."ReportComparablePurpose";
ALTER TABLE public.agent_property_reports
  DROP CONSTRAINT IF EXISTS agent_reports_future_vision,
  DROP COLUMN IF EXISTS "targetFinishOn",
  DROP COLUMN IF EXISTS "forecastSaleGBP",
  DROP COLUMN IF EXISTS "proposedPriceGBP";
ALTER TABLE public.landlord_listings
  DROP CONSTRAINT IF EXISTS landlord_listings_asking_price,
  DROP COLUMN IF EXISTS "askingPriceGBP";
