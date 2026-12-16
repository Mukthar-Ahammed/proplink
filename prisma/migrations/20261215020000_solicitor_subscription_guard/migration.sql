-- Fix for ADR-095 (V3-1): Solicitors pay a subscription (Brief v3.0 §2, §3),
-- but the subscription guard still admitted only Agents and Investors, so a
-- Solicitor's subscription would have been refused when stored. Additive.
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
        OR (NEW.audience IN ('LEAD_INVESTOR', 'CO_INVESTOR') AND p.role = 'INVESTOR')
        OR (NEW.audience = 'SOLICITOR' AND p.role = 'SOLICITOR'))
  ) THEN
    RAISE EXCEPTION 'Only Agents, Investors and Solicitors hold subscriptions (Landlords and Buyers never pay)'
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
