-- V3-4 task 7 (Brief v3.0 §6 "Client-account view: funds in and out,
-- source-of-funds checks"; ADR-102). Tracking only: nothing here moves or
-- holds money. The project's ACTIVE Solicitor records the source-of-funds
-- check on each pledge and every payment out of their client account; funds
-- in stay in project_fund_statuses (ADR-049). Both tables are server-only.
-- Additive only. Rollback: rollback.sql in this directory.

CREATE TYPE public."SourceOfFundsStatus" AS ENUM ('IN_PROGRESS', 'PASSED', 'FAILED');
CREATE TYPE public."ClientPaymentKind" AS ENUM (
  'CAPITAL_RETURN', 'PROFIT_SHARE', 'LANDLORD_PRICE', 'AGENT_FEE',
  'WORKS_COSTS', 'SOLICITOR_FEE', 'PLATFORM_FEE', 'OTHER'
);

-- ── Source-of-funds checks (history kept; the latest counts) ───────────
CREATE TABLE public.project_source_of_funds_checks (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "pledgeId" UUID NOT NULL,
    "status" public."SourceOfFundsStatus" NOT NULL,
    "note" TEXT,
    "recordedBy" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_source_of_funds_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_source_of_funds_checks_fields CHECK (
      ("note" IS NULL OR length(btrim("note")) BETWEEN 2 AND 500) AND
      ("status" <> 'FAILED' OR "note" IS NOT NULL)
    )
);
CREATE INDEX "project_source_of_funds_checks_pledge_idx"
  ON public.project_source_of_funds_checks ("pledgeId", "recordedAt");
CREATE INDEX "project_source_of_funds_checks_project_idx"
  ON public.project_source_of_funds_checks ("projectId");
ALTER TABLE public.project_source_of_funds_checks
  ADD CONSTRAINT "project_source_of_funds_checks_projectId_fkey" FOREIGN KEY ("projectId")
  REFERENCES public.investor_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_source_of_funds_checks
  ADD CONSTRAINT "project_source_of_funds_checks_pledgeId_fkey" FOREIGN KEY ("pledgeId")
  REFERENCES public.project_pledges(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_source_of_funds_checks
  ADD CONSTRAINT "project_source_of_funds_checks_recordedBy_fkey" FOREIGN KEY ("recordedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_source_of_funds_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF public.proplink_project_role(NEW."projectId", NEW."recordedBy") IS DISTINCT FROM 'SOLICITOR' THEN
    RAISE EXCEPTION 'The project''s Solicitor records source-of-funds checks'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.project_pledges pl
    WHERE pl.id = NEW."pledgeId" AND pl."projectId" = NEW."projectId"
  ) THEN
    RAISE EXCEPTION 'The pledge belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_source_of_funds_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_source_of_funds_guard
  BEFORE INSERT ON public.project_source_of_funds_checks
  FOR EACH ROW EXECUTE FUNCTION public.proplink_source_of_funds_guard();
CREATE TRIGGER proplink_source_of_funds_append_only
  BEFORE UPDATE OR DELETE ON public.project_source_of_funds_checks
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

-- ── Payments out of the client account (voided, never edited) ──────────
-- The payee is a party of the project (payeeId) or someone outside the app,
-- such as a contractor or PropLink itself (payeeName).
CREATE TABLE public.project_client_payments (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "kind" public."ClientPaymentKind" NOT NULL,
    "payeeId" UUID,
    "payeeName" TEXT,
    "amountGBP" BIGINT NOT NULL,
    "paidOn" DATE NOT NULL,
    "reference" TEXT,
    "recordedBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedBy" UUID,
    "voidReason" TEXT,
    CONSTRAINT "project_client_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_client_payments_fields CHECK (
      "amountGBP" BETWEEN 1 AND 100000000000000 AND
      (("payeeId" IS NULL) <> ("payeeName" IS NULL)) AND
      ("payeeName" IS NULL OR length(btrim("payeeName")) BETWEEN 2 AND 200) AND
      ("reference" IS NULL OR length(btrim("reference")) BETWEEN 2 AND 300) AND
      (("voidedAt" IS NULL) = ("voidedBy" IS NULL)) AND
      (("voidedAt" IS NULL) = ("voidReason" IS NULL)) AND
      ("voidReason" IS NULL OR length(btrim("voidReason")) BETWEEN 3 AND 300)
    )
);
CREATE INDEX "project_client_payments_project_idx"
  ON public.project_client_payments ("projectId", "paidOn");
CREATE INDEX "project_client_payments_payee_idx"
  ON public.project_client_payments ("payeeId");
ALTER TABLE public.project_client_payments
  ADD CONSTRAINT "project_client_payments_projectId_fkey" FOREIGN KEY ("projectId")
  REFERENCES public.investor_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_client_payments
  ADD CONSTRAINT "project_client_payments_payeeId_fkey" FOREIGN KEY ("payeeId")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_client_payments
  ADD CONSTRAINT "project_client_payments_recordedBy_fkey" FOREIGN KEY ("recordedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_client_payments
  ADD CONSTRAINT "project_client_payments_voidedBy_fkey" FOREIGN KEY ("voidedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_client_payment_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.proplink_project_role(NEW."projectId", NEW."recordedBy") IS DISTINCT FROM 'SOLICITOR'
       OR NEW."voidedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'The project''s Solicitor records client-account payments'
        USING ERRCODE = 'check_violation';
    END IF;
    -- A named payee is a party of this project.
    IF NEW."payeeId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      JOIN public.landlord_listings l ON l.id = pr."listingId"
      WHERE pr.id = NEW."projectId"
        AND NEW."payeeId" IN (pr."agentId", pr."leadInvestorId", l."ownerId")
    ) AND NOT EXISTS (
      SELECT 1 FROM public.project_pledges pl
      WHERE pl."projectId" = NEW."projectId" AND pl."investorId" = NEW."payeeId"
    ) THEN
      RAISE EXCEPTION 'The payee is not a party of this project' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- The only change: voiding once, with a reason, by the project's Solicitor.
  IF NEW."projectId" <> OLD."projectId" OR NEW.kind <> OLD.kind
     OR NEW."payeeId" IS DISTINCT FROM OLD."payeeId"
     OR NEW."payeeName" IS DISTINCT FROM OLD."payeeName"
     OR NEW."amountGBP" <> OLD."amountGBP" OR NEW."paidOn" <> OLD."paidOn"
     OR NEW.reference IS DISTINCT FROM OLD.reference OR NEW."recordedBy" <> OLD."recordedBy"
     OR NEW."createdAt" <> OLD."createdAt" OR OLD."voidedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A payment is never edited; void it and record it again'
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.proplink_project_role(NEW."projectId", NEW."voidedBy") IS DISTINCT FROM 'SOLICITOR' THEN
    RAISE EXCEPTION 'The project''s Solicitor voids client-account payments'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_client_payment_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_client_payment_guard
  BEFORE INSERT OR UPDATE ON public.project_client_payments
  FOR EACH ROW EXECUTE FUNCTION public.proplink_client_payment_guard();
CREATE TRIGGER proplink_client_payment_no_delete
  BEFORE DELETE ON public.project_client_payments
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();

-- Server-only.
ALTER TABLE public.project_source_of_funds_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_client_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_source_of_funds_checks FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.project_client_payments FROM PUBLIC, anon, authenticated;
