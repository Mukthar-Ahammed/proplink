-- Rollback for 20261215050000_client_account. Refuses while any record
-- exists, so no Solicitor's client-account record is lost silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_source_of_funds_checks)
     OR EXISTS (SELECT 1 FROM public.project_client_payments) THEN
    RAISE EXCEPTION 'Client-account records exist; export them before rolling back';
  END IF;
END;
$$;
DROP TABLE IF EXISTS public.project_client_payments;
DROP TABLE IF EXISTS public.project_source_of_funds_checks;
DROP FUNCTION IF EXISTS public.proplink_client_payment_guard();
DROP FUNCTION IF EXISTS public.proplink_source_of_funds_guard();
DROP TYPE IF EXISTS public."ClientPaymentKind";
DROP TYPE IF EXISTS public."SourceOfFundsStatus";
