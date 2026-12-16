-- Rollback of 20261215000000_platform_fee. Refuses if any fee was recorded
-- (the ledger of that project balances only with it).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_platform_fees) THEN
    RAISE EXCEPTION 'Platform fees are recorded; rolling back would unbalance their ledgers';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.proplink_ledger_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  net BIGINT;
  shares BIGINT;
BEGIN
  IF NEW."entryType" NOT IN ('PROFIT_SHARE', 'LOSS_SHARE') THEN
    RETURN NULL;
  END IF;
  SELECT "netProfitGBP" INTO net FROM public.project_sales WHERE id = NEW."saleId";
  SELECT COALESCE(sum("amountGBP"), 0) INTO shares FROM public.distribution_ledger
    WHERE "saleId" = NEW."saleId" AND "entryType" IN ('PROFIT_SHARE', 'LOSS_SHARE');
  IF shares <> net THEN
    RAISE EXCEPTION 'Shares (%) must add up to the net result (%)', shares, net
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_ledger_balance() FROM PUBLIC, anon, authenticated;

DROP TABLE public.project_platform_fees;
DROP FUNCTION public.proplink_platform_fee_guard();
