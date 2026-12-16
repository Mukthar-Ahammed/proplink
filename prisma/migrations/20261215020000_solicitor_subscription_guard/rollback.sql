-- Rollback of 20261215020000_solicitor_subscription_guard. Refuses while
-- Solicitor subscriptions exist (they would fail their next update).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.subscriptions WHERE audience = 'SOLICITOR') THEN
    RAISE EXCEPTION 'Solicitor subscriptions exist; keep the guard that admits them';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.proplink_subscription_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = NEW."profileId"
      AND ((NEW.audience = 'AGENT' AND p.role = 'AGENT')
        OR (NEW.audience IN ('LEAD_INVESTOR', 'CO_INVESTOR') AND p.role = 'INVESTOR'))
  ) THEN
    RAISE EXCEPTION 'Only Agents and Investors hold subscriptions (Landlords and Buyers never pay)'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."profileId" <> OLD."profileId"
     OR NEW."providerSubscriptionId" <> OLD."providerSubscriptionId") THEN
    RAISE EXCEPTION 'Subscription owner cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_subscription_guard() FROM PUBLIC, anon, authenticated;
