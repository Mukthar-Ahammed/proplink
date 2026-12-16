-- ADR-098 (Brief v3.0 §4 step 13, §6, §8): the 1% platform fee on net
-- profit, deducted by the Solicitor at settlement. Recorded once per sale,
-- only while PLATFORM_FEE_ENABLED is on (legal sign-off, Brief §14).
-- Additive: a new append-only table, and the ledger balance check now
-- requires profit shares to add up to net profit less the recorded fee.

CREATE TABLE public.project_platform_fees (
    "id"           UUID NOT NULL,
    "projectId"    UUID NOT NULL REFERENCES public.investor_projects(id) ON DELETE RESTRICT,
    "saleId"       UUID NOT NULL REFERENCES public.project_sales(id) ON DELETE RESTRICT,
    "agreementId"  UUID NOT NULL REFERENCES public.project_agreements(id) ON DELETE RESTRICT,
    "netProfitGBP" BIGINT NOT NULL,
    "basisPoints"  INTEGER NOT NULL,
    "feeGBP"       BIGINT NOT NULL,
    "recordedBy"   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_platform_fees_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_platform_fees_one_per_sale UNIQUE ("saleId"),
    CONSTRAINT project_platform_fees_one_per_project UNIQUE ("projectId"),
    -- A fee only on a profit; rounded down to the penny.
    CONSTRAINT project_platform_fees_amount CHECK (
      "netProfitGBP" > 0 AND
      "basisPoints" BETWEEN 1 AND 1000 AND
      "feeGBP" = ("netProfitGBP" * "basisPoints") / 10000
    )
);

CREATE OR REPLACE FUNCTION public.proplink_platform_fee_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  sale public.project_sales%ROWTYPE;
BEGIN
  SELECT * INTO sale FROM public.project_sales WHERE id = NEW."saleId";
  IF sale.id IS NULL OR sale."projectId" <> NEW."projectId" OR sale.status <> 'CONFIRMED'
     OR sale."netProfitGBP" <> NEW."netProfitGBP" THEN
    RAISE EXCEPTION 'The fee is taken on the project''s confirmed sale and its net profit'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.project_solicitors s
    WHERE s."projectId" = NEW."projectId" AND s."profileId" = NEW."recordedBy" AND s.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'The project''s Solicitor records the fee' USING ERRCODE = 'check_violation';
  END IF;
  -- Only as part of settlement, never after it.
  IF EXISTS (SELECT 1 FROM public.distribution_ledger WHERE "saleId" = NEW."saleId") THEN
    RAISE EXCEPTION 'The project is already settled' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_platform_fee_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_platform_fee_guard
  BEFORE INSERT ON public.project_platform_fees
  FOR EACH ROW EXECUTE FUNCTION public.proplink_platform_fee_guard();
CREATE TRIGGER proplink_platform_fee_append_only
  BEFORE UPDATE OR DELETE ON public.project_platform_fees
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
CREATE TRIGGER proplink_platform_fee_no_truncate
  BEFORE TRUNCATE ON public.project_platform_fees
  FOR EACH STATEMENT EXECUTE FUNCTION public.proplink_refuse_change();

ALTER TABLE public.project_platform_fees ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.project_platform_fees FROM PUBLIC, anon, authenticated;

-- At commit: profit (or loss) shares add up to the net result less the fee.
CREATE OR REPLACE FUNCTION public.proplink_ledger_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  net BIGINT;
  fee BIGINT;
  shares BIGINT;
BEGIN
  IF NEW."entryType" NOT IN ('PROFIT_SHARE', 'LOSS_SHARE') THEN
    RETURN NULL;
  END IF;
  SELECT "netProfitGBP" INTO net FROM public.project_sales WHERE id = NEW."saleId";
  SELECT COALESCE(sum("feeGBP"), 0) INTO fee FROM public.project_platform_fees
    WHERE "saleId" = NEW."saleId";
  SELECT COALESCE(sum("amountGBP"), 0) INTO shares FROM public.distribution_ledger
    WHERE "saleId" = NEW."saleId" AND "entryType" IN ('PROFIT_SHARE', 'LOSS_SHARE');
  IF shares <> net - fee THEN
    RAISE EXCEPTION 'Shares (%) must add up to the net result less the platform fee (%)',
      shares, net - fee USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_ledger_balance() FROM PUBLIC, anon, authenticated;
