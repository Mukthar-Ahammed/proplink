-- Rollback for 20261128000000_solicitor_fees (ADR-087).
-- Restores the project cost guard from 20261119050000 and drops solicitor
-- invoices, tracked client-money payments, the fee limits and the firms'
-- payment account columns. Run only before any real payment is taken:
-- paid invoices are the record of money the firm received.

CREATE OR REPLACE FUNCTION public.proplink_project_cost_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF COALESCE(public.proplink_project_role(NEW."projectId", NEW."recordedBy"), '') NOT IN ('SOLICITOR', 'AGENT')
       OR NEW."voidedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'The project''s Agent or Solicitor records costs' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'Costs are recorded on live projects' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW.category <> OLD.category
     OR NEW.description <> OLD.description OR NEW."amountGBP" <> OLD."amountGBP"
     OR NEW."incurredOn" <> OLD."incurredOn" OR NEW."recordedBy" <> OLD."recordedBy"
     OR NEW."createdAt" <> OLD."createdAt" OR OLD."voidedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A cost is never edited; void it and record it again'
      USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(public.proplink_project_role(NEW."projectId", NEW."voidedBy"), '') NOT IN ('SOLICITOR', 'AGENT') THEN
    RAISE EXCEPTION 'The project''s Agent or Solicitor voids costs' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_cost_guard() FROM PUBLIC, anon, authenticated;

DROP TABLE public.project_legal_payments;
DROP FUNCTION public.proplink_project_legal_payment_guard();
DROP TYPE public."LegalPaymentStatus";
DROP TYPE public."LegalPaymentKind";

DROP TABLE public.solicitor_invoices;
DROP FUNCTION public.proplink_solicitor_invoice_guard();
DROP TYPE public."SolicitorInvoiceStatus";
DROP TYPE public."SolicitorInvoiceKind";

DROP TABLE public.solicitor_fee_settings;

ALTER TABLE public.solicitor_firms DROP CONSTRAINT solicitor_firms_payout;
DROP INDEX public."solicitor_firms_payoutAccountId_key";
ALTER TABLE public.solicitor_firms
  DROP COLUMN "payoutsCheckedAt",
  DROP COLUMN "payoutsEnabled",
  DROP COLUMN "payoutAccountId";
