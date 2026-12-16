-- Developer Brief v3.0, phase V3-2 tasks 5 to 7 (ADR-093): the Landlord's
-- asking price, the Agent's valuation comparables and proposed price, the
-- Landlord's recorded agreement to that price before publishing, an Admin
-- alert with an independent RICS valuation offer when the valuation and the
-- asking price differ by more than the Admin threshold, and the Agent's
-- "future vision" (itemised budget, target finish, forecast sale value with
-- comparables). Additive only. Rollback: rollback.sql in this directory.

ALTER TABLE public.landlord_listings
  ADD COLUMN "askingPriceGBP" BIGINT,
  ADD CONSTRAINT landlord_listings_asking_price CHECK (
    "askingPriceGBP" IS NULL OR "askingPriceGBP" BETWEEN 100 AND 100000000000
  );

ALTER TABLE public.agent_property_reports
  ADD COLUMN "proposedPriceGBP" BIGINT,
  ADD COLUMN "forecastSaleGBP" BIGINT,
  ADD COLUMN "targetFinishOn" DATE,
  ADD CONSTRAINT agent_reports_future_vision CHECK (
    ("proposedPriceGBP" IS NULL OR "proposedPriceGBP" BETWEEN 100 AND 100000000000) AND
    ("forecastSaleGBP" IS NULL OR "forecastSaleGBP" BETWEEN 100 AND 100000000000)
  );

-- The itemised refurbishment budget (brief example £25,000-£30,000).
CREATE TABLE public.agent_report_budget_items (
    "reportId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "lowGBP" BIGINT NOT NULL,
    "highGBP" BIGINT NOT NULL,
    CONSTRAINT "agent_report_budget_items_pkey" PRIMARY KEY ("reportId", "position"),
    CONSTRAINT "agent_report_budget_items_reportId_fkey" FOREIGN KEY ("reportId")
      REFERENCES public.agent_property_reports ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT agent_report_budget_items_values CHECK (
      "position" BETWEEN 0 AND 29 AND
      length("label") BETWEEN 2 AND 120 AND
      "lowGBP" >= 0 AND "highGBP" >= "lowGBP" AND "highGBP" <= 100000000000
    )
);

CREATE TYPE public."ReportComparablePurpose" AS ENUM ('VALUATION', 'FORECAST');

-- Comparable sales: VALUATION ones back today's valuation (private, like the
-- valuation itself); FORECAST ones back the forecast sale value (investors).
CREATE TABLE public.agent_report_comparables (
    "reportId" UUID NOT NULL,
    "purpose" public."ReportComparablePurpose" NOT NULL,
    "position" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "priceGBP" BIGINT NOT NULL,
    "soldOn" DATE,
    "source" TEXT,
    CONSTRAINT "agent_report_comparables_pkey" PRIMARY KEY ("reportId", "purpose", "position"),
    CONSTRAINT "agent_report_comparables_reportId_fkey" FOREIGN KEY ("reportId")
      REFERENCES public.agent_property_reports ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT agent_report_comparables_values CHECK (
      "position" BETWEEN 0 AND 9 AND
      length("description") BETWEEN 3 AND 200 AND
      ("source" IS NULL OR length("source") <= 120) AND
      "priceGBP" BETWEEN 100 AND 100000000000
    )
);

-- The Landlord's agreement to the mandated Agent's proposed price, tied to
-- the report version it was read from. Append-only.
CREATE TABLE public.listing_price_agreements (
    "id" UUID NOT NULL,
    "listingId" UUID NOT NULL,
    "mandateId" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "reportVersion" INTEGER NOT NULL,
    "priceGBP" BIGINT NOT NULL,
    "askingPriceGBP" BIGINT,
    "valuationGBP" BIGINT,
    "agreedBy" UUID NOT NULL,
    "agreedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "listing_price_agreements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "listing_price_agreements_listingId_fkey" FOREIGN KEY ("listingId")
      REFERENCES public.landlord_listings ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "listing_price_agreements_mandateId_fkey" FOREIGN KEY ("mandateId")
      REFERENCES public.mandates ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "listing_price_agreements_report_fkey" FOREIGN KEY ("reportId", "reportVersion")
      REFERENCES public.agent_property_report_versions ("reportId", "version") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT listing_price_agreements_values CHECK (
      "priceGBP" BETWEEN 100 AND 100000000000 AND "reportVersion" >= 1
    )
);
CREATE UNIQUE INDEX "listing_price_agreements_once" ON public.listing_price_agreements ("mandateId", "reportVersion");
CREATE INDEX "listing_price_agreements_listing" ON public.listing_price_agreements ("listingId", "agreedAt");

CREATE OR REPLACE FUNCTION public.proplink_price_agreement_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'A price agreement cannot be changed or removed'
    USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_price_agreement_immutable() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER listing_price_agreements_immutable
  BEFORE UPDATE OR DELETE ON public.listing_price_agreements
  FOR EACH ROW EXECUTE FUNCTION public.proplink_price_agreement_immutable();

CREATE TYPE public."RicsValuationResponse" AS ENUM ('WANTED', 'DECLINED');

-- Raised when a submitted report's valuation and the asking price differ by
-- more than the Admin threshold. The RICS offer and the Landlord's answer are
-- recorded only; nothing is paid in the app.
CREATE TABLE public.valuation_gap_alerts (
    "id" UUID NOT NULL,
    "listingId" UUID NOT NULL,
    "reportId" UUID NOT NULL,
    "reportVersion" INTEGER NOT NULL,
    "askingPriceGBP" BIGINT NOT NULL,
    "valuationGBP" BIGINT NOT NULL,
    "gapBasisPoints" INTEGER NOT NULL,
    "thresholdBasisPoints" INTEGER NOT NULL,
    "ricsResponse" public."RicsValuationResponse",
    "respondedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "reviewedBy" UUID,
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "valuation_gap_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "valuation_gap_alerts_listingId_fkey" FOREIGN KEY ("listingId")
      REFERENCES public.landlord_listings ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "valuation_gap_alerts_report_fkey" FOREIGN KEY ("reportId", "reportVersion")
      REFERENCES public.agent_property_report_versions ("reportId", "version") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT valuation_gap_alerts_values CHECK (
      "gapBasisPoints" > "thresholdBasisPoints" AND "thresholdBasisPoints" > 0 AND
      (("ricsResponse" IS NULL) = ("respondedAt" IS NULL)) AND
      (("reviewedAt" IS NULL) = ("reviewedBy" IS NULL)) AND
      ("reviewNote" IS NULL OR length("reviewNote") <= 1000)
    )
);
-- One alert per report version and asking price (a changed asking price is
-- checked again).
CREATE UNIQUE INDEX "valuation_gap_alerts_once"
  ON public.valuation_gap_alerts ("reportId", "reportVersion", "askingPriceGBP");
CREATE INDEX "valuation_gap_alerts_open" ON public.valuation_gap_alerts ("reviewedAt", "createdAt");
CREATE INDEX "valuation_gap_alerts_listing" ON public.valuation_gap_alerts ("listingId");

-- Private: server-only, no Data API access.
ALTER TABLE public.agent_report_budget_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_report_comparables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listing_price_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.valuation_gap_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_report_budget_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_report_comparables FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.listing_price_agreements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.valuation_gap_alerts FROM PUBLIC, anon, authenticated;
