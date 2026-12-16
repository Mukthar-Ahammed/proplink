-- ADR-087 (OD-44): solicitor fees. The Lead Investor pays the project
-- Solicitor's invoiced fees (engagement fee, disbursements, abortive fees)
-- by card in PropLink; the money goes straight to the firm's own Stripe
-- account (PropLink takes nothing). Client money (deposit, completion money)
-- never moves through PropLink: the Solicitor records what is due and the
-- Lead Investor confirms they paid it to the firm's client account.
-- Additive only: two settings/record tables, one tracking table, three new
-- firm columns, and the project cost guard replaced by a version that lets
-- an Admin void the cost of a refunded invoice.
-- Rollback: rollback.sql in this directory.

-- ── The firm's own payment account (Stripe Connect) ─────────────────────

ALTER TABLE public.solicitor_firms
  ADD COLUMN "payoutAccountId" TEXT,
  ADD COLUMN "payoutsEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "payoutsCheckedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "solicitor_firms_payoutAccountId_key"
  ON public.solicitor_firms ("payoutAccountId") WHERE "payoutAccountId" IS NOT NULL;
ALTER TABLE public.solicitor_firms ADD CONSTRAINT solicitor_firms_payout CHECK (
  ("payoutAccountId" IS NULL OR length("payoutAccountId") BETWEEN 3 AND 255) AND
  (NOT "payoutsEnabled" OR "payoutAccountId" IS NOT NULL)
);

-- ── Admin limits on card payments ───────────────────────────────────────

CREATE TABLE public.solicitor_fee_settings (
    "id" INTEGER NOT NULL DEFAULT 1,
    "maxEngagementFeeGBP" BIGINT NOT NULL DEFAULT 50000,
    "maxCardPaymentGBP" BIGINT NOT NULL DEFAULT 500000,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" UUID,
    CONSTRAINT "solicitor_fee_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_fee_settings_single CHECK ("id" = 1),
    CONSTRAINT solicitor_fee_settings_ranges CHECK (
      "maxEngagementFeeGBP" BETWEEN 1000 AND 500000 AND
      "maxCardPaymentGBP" BETWEEN 1000 AND 2500000 AND
      "maxEngagementFeeGBP" <= "maxCardPaymentGBP"
    )
);
ALTER TABLE public.solicitor_fee_settings
  ADD CONSTRAINT "solicitor_fee_settings_updatedBy_fkey" FOREIGN KEY ("updatedBy")
  REFERENCES public.profiles(id) ON DELETE SET NULL ON UPDATE CASCADE;
INSERT INTO public.solicitor_fee_settings ("id") VALUES (1);
ALTER TABLE public.solicitor_fee_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.solicitor_fee_settings FROM PUBLIC, anon, authenticated;

-- ── Invoices the Lead Investor pays by card ─────────────────────────────

CREATE TYPE public."SolicitorInvoiceKind" AS ENUM ('ENGAGEMENT', 'DISBURSEMENT', 'ABORTIVE');
CREATE TYPE public."SolicitorInvoiceStatus" AS ENUM ('ISSUED', 'PAID', 'VOID', 'REFUNDED');

CREATE TABLE public.solicitor_invoices (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "kind" public."SolicitorInvoiceKind" NOT NULL,
    "reference" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amountGBP" BIGINT NOT NULL,
    "status" public."SolicitorInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "issuedBy" UUID NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkoutSessionId" TEXT,
    "checkoutStartedAt" TIMESTAMP(3),
    "paymentRef" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidBy" UUID,
    "costId" UUID,
    "voidedAt" TIMESTAMP(3),
    "voidedBy" UUID,
    "voidReason" TEXT,
    "refundRef" TEXT,
    "refundedAt" TIMESTAMP(3),
    "refundedBy" UUID,
    "refundReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "solicitor_invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_invoices_text CHECK (
      length(btrim("reference")) BETWEEN 1 AND 60 AND
      length(btrim("description")) BETWEEN 3 AND 300 AND
      ("voidReason" IS NULL OR length(btrim("voidReason")) BETWEEN 3 AND 500) AND
      ("refundReason" IS NULL OR length(btrim("refundReason")) BETWEEN 3 AND 500)
    ),
    CONSTRAINT solicitor_invoices_amount CHECK ("amountGBP" BETWEEN 100 AND 2500000),
    CONSTRAINT solicitor_invoices_fields CHECK (
      (("checkoutSessionId" IS NULL) = ("checkoutStartedAt" IS NULL)) AND
      -- Each ending is complete, and only its own ending is recorded.
      (("status" IN ('PAID', 'REFUNDED')) = ("paidAt" IS NOT NULL)) AND
      (("paidAt" IS NULL) = ("paidBy" IS NULL)) AND
      (("paidAt" IS NULL) = ("paymentRef" IS NULL)) AND
      (("status" = 'VOID') = ("voidedAt" IS NOT NULL)) AND
      (("voidedAt" IS NULL) = ("voidedBy" IS NULL)) AND
      (("voidedAt" IS NULL) = ("voidReason" IS NULL)) AND
      (("status" = 'REFUNDED') = ("refundedAt" IS NOT NULL)) AND
      (("refundedAt" IS NULL) = ("refundedBy" IS NULL)) AND
      (("refundedAt" IS NULL) = ("refundReason" IS NULL)) AND
      (("refundedAt" IS NULL) = ("refundRef" IS NULL)) AND
      ("costId" IS NULL OR "paidAt" IS NOT NULL)
    )
);
-- One live engagement fee per appointment.
CREATE UNIQUE INDEX "solicitor_invoices_one_engagement"
  ON public.solicitor_invoices ("appointmentId")
  WHERE "kind" = 'ENGAGEMENT' AND "status" IN ('ISSUED', 'PAID');
CREATE UNIQUE INDEX "solicitor_invoices_checkoutSessionId_key"
  ON public.solicitor_invoices ("checkoutSessionId") WHERE "checkoutSessionId" IS NOT NULL;
CREATE UNIQUE INDEX "solicitor_invoices_paymentRef_key"
  ON public.solicitor_invoices ("paymentRef") WHERE "paymentRef" IS NOT NULL;
CREATE UNIQUE INDEX "solicitor_invoices_costId_key"
  ON public.solicitor_invoices ("costId") WHERE "costId" IS NOT NULL;
CREATE INDEX "solicitor_invoices_projectId_idx" ON public.solicitor_invoices ("projectId", "issuedAt");
CREATE INDEX "solicitor_invoices_status_idx" ON public.solicitor_invoices ("status");
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_projectId_fkey" FOREIGN KEY ("projectId")
  REFERENCES public.investor_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_appointmentId_fkey" FOREIGN KEY ("appointmentId")
  REFERENCES public.project_solicitors(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_firmId_fkey" FOREIGN KEY ("firmId")
  REFERENCES public.solicitor_firms(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_issuedBy_fkey" FOREIGN KEY ("issuedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_paidBy_fkey" FOREIGN KEY ("paidBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_voidedBy_fkey" FOREIGN KEY ("voidedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_refundedBy_fkey" FOREIGN KEY ("refundedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_invoices
  ADD CONSTRAINT "solicitor_invoices_costId_fkey" FOREIGN KEY ("costId")
  REFERENCES public.project_costs(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_solicitor_invoice_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_max_engagement BIGINT;
  v_max_card BIGINT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ISSUED' OR NEW."checkoutSessionId" IS NOT NULL
       OR NEW."paidAt" IS NOT NULL OR NEW."voidedAt" IS NOT NULL
       OR NEW."refundedAt" IS NOT NULL OR NEW."costId" IS NOT NULL THEN
      RAISE EXCEPTION 'An invoice starts issued and unpaid' USING ERRCODE = 'check_violation';
    END IF;
    -- Issued by the project's accepted Solicitor, for their own appointment.
    IF NOT EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s.id = NEW."appointmentId" AND s."projectId" = NEW."projectId"
        AND s."firmId" = NEW."firmId" AND s."profileId" = NEW."issuedBy"
        AND s.status = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'The project''s Solicitor issues invoices' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'Invoices are issued on live projects' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.solicitor_firms f
      WHERE f.id = NEW."firmId" AND f.status = 'APPROVED' AND f."payoutsEnabled"
    ) THEN
      RAISE EXCEPTION 'The firm must be approved and able to take card payments' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "maxEngagementFeeGBP", "maxCardPaymentGBP" INTO v_max_engagement, v_max_card
    FROM public.solicitor_fee_settings WHERE id = 1;
    IF NEW."amountGBP" > COALESCE(v_max_card, 500000) THEN
      RAISE EXCEPTION 'The amount is above the card payment limit' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.kind = 'ENGAGEMENT' AND NEW."amountGBP" > COALESCE(v_max_engagement, 50000) THEN
      RAISE EXCEPTION 'The engagement fee is above the limit' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."projectId" <> OLD."projectId" OR NEW."appointmentId" <> OLD."appointmentId"
     OR NEW."firmId" <> OLD."firmId" OR NEW.kind <> OLD.kind
     OR NEW.reference <> OLD.reference OR NEW.description <> OLD.description
     OR NEW."amountGBP" <> OLD."amountGBP" OR NEW."issuedBy" <> OLD."issuedBy"
     OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'An invoice cannot be rewritten; void it and issue another' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('VOID', 'REFUNDED') THEN
    RAISE EXCEPTION 'A closed invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'ISSUED' AND NEW.status IN ('PAID', 'VOID')) OR
    (OLD.status = 'PAID' AND NEW.status = 'REFUNDED')
  ) THEN
    RAISE EXCEPTION 'An invoice cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  -- A checkout is started (or restarted) only while the invoice is unpaid.
  IF NEW."checkoutSessionId" IS DISTINCT FROM OLD."checkoutSessionId"
     AND (OLD.status <> 'ISSUED' OR NEW.status <> 'ISSUED') THEN
    RAISE EXCEPTION 'Checkout is started on an unpaid invoice' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'ISSUED' AND NEW.status = 'PAID' AND NOT EXISTS (
    SELECT 1 FROM public.investor_projects pr
    WHERE pr.id = NEW."projectId" AND pr."leadInvestorId" = NEW."paidBy"
  ) THEN
    RAISE EXCEPTION 'The Lead Investor pays the Solicitor''s invoices' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'PAID' AND (
       NEW."paidAt" IS DISTINCT FROM OLD."paidAt" OR NEW."paidBy" IS DISTINCT FROM OLD."paidBy"
       OR NEW."paymentRef" IS DISTINCT FROM OLD."paymentRef"
       OR (OLD."costId" IS NOT NULL AND NEW."costId" IS DISTINCT FROM OLD."costId")) THEN
    RAISE EXCEPTION 'A payment record is fixed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."costId" IS DISTINCT FROM OLD."costId" AND NEW."costId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.project_costs c
    WHERE c.id = NEW."costId" AND c."projectId" = NEW."projectId"
      AND c.category = 'LEGAL_FEES' AND c."amountGBP" = NEW."amountGBP"
  ) THEN
    RAISE EXCEPTION 'The cost must be this invoice''s legal fee' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'VOID' AND NOT (
    NEW."voidedBy" = NEW."issuedBy" OR EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."voidedBy" AND p.role = 'ADMIN'
    )
  ) THEN
    RAISE EXCEPTION 'The issuing Solicitor or an Admin voids an invoice' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'REFUNDED' AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."refundedBy" AND p.role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'An Admin refunds a payment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_invoice_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_solicitor_invoice_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_invoices
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_invoice_guard();
CREATE TRIGGER proplink_solicitor_invoice_no_delete
  BEFORE DELETE ON public.solicitor_invoices
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
ALTER TABLE public.solicitor_invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.solicitor_invoices FROM PUBLIC, anon, authenticated;

-- ── Client money, tracked only (paid to the firm's client account) ──────

CREATE TYPE public."LegalPaymentKind" AS ENUM ('DEPOSIT', 'COMPLETION');
CREATE TYPE public."LegalPaymentStatus" AS ENUM ('DUE', 'PAID_OUTSIDE', 'CANCELLED');

CREATE TABLE public.project_legal_payments (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "appointmentId" UUID NOT NULL,
    "kind" public."LegalPaymentKind" NOT NULL,
    "amountGBP" BIGINT NOT NULL,
    "dueOn" DATE NOT NULL,
    "note" TEXT,
    "status" public."LegalPaymentStatus" NOT NULL DEFAULT 'DUE',
    "recordedBy" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledBy" UUID,
    "cancelReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "project_legal_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_legal_payments_fields CHECK (
      "amountGBP" BETWEEN 100 AND 100000000000000 AND
      ("note" IS NULL OR length(btrim("note")) BETWEEN 3 AND 500) AND
      ("cancelReason" IS NULL OR length(btrim("cancelReason")) BETWEEN 3 AND 500) AND
      (("status" = 'PAID_OUTSIDE') = ("confirmedAt" IS NOT NULL)) AND
      (("confirmedAt" IS NULL) = ("confirmedBy" IS NULL)) AND
      (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL)) AND
      (("cancelledAt" IS NULL) = ("cancelledBy" IS NULL)) AND
      (("cancelledAt" IS NULL) = ("cancelReason" IS NULL))
    )
);
-- One open amount of each kind per project.
CREATE UNIQUE INDEX "project_legal_payments_one_due"
  ON public.project_legal_payments ("projectId", "kind") WHERE "status" = 'DUE';
CREATE INDEX "project_legal_payments_projectId_idx" ON public.project_legal_payments ("projectId");
ALTER TABLE public.project_legal_payments
  ADD CONSTRAINT "project_legal_payments_projectId_fkey" FOREIGN KEY ("projectId")
  REFERENCES public.investor_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_legal_payments
  ADD CONSTRAINT "project_legal_payments_appointmentId_fkey" FOREIGN KEY ("appointmentId")
  REFERENCES public.project_solicitors(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_legal_payments
  ADD CONSTRAINT "project_legal_payments_recordedBy_fkey" FOREIGN KEY ("recordedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_legal_payments
  ADD CONSTRAINT "project_legal_payments_confirmedBy_fkey" FOREIGN KEY ("confirmedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.project_legal_payments
  ADD CONSTRAINT "project_legal_payments_cancelledBy_fkey" FOREIGN KEY ("cancelledBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_project_legal_payment_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DUE' OR NEW."confirmedAt" IS NOT NULL OR NEW."cancelledAt" IS NOT NULL THEN
      RAISE EXCEPTION 'A payment starts as due' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s.id = NEW."appointmentId" AND s."projectId" = NEW."projectId"
        AND s."profileId" = NEW."recordedBy" AND s.status = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'The project''s Solicitor records what is due' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'Payments are recorded on live projects' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW."appointmentId" <> OLD."appointmentId"
     OR NEW.kind <> OLD.kind OR NEW."amountGBP" <> OLD."amountGBP"
     OR NEW."dueOn" <> OLD."dueOn" OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW."recordedBy" <> OLD."recordedBy" OR NEW."recordedAt" <> OLD."recordedAt" THEN
    RAISE EXCEPTION 'A payment record cannot be rewritten; cancel it and record it again' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'DUE' THEN
    RAISE EXCEPTION 'A settled payment record cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'PAID_OUTSIDE' AND NOT EXISTS (
    SELECT 1 FROM public.investor_projects pr
    WHERE pr.id = NEW."projectId" AND pr."leadInvestorId" = NEW."confirmedBy"
  ) THEN
    RAISE EXCEPTION 'The Lead Investor confirms they paid' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'CANCELLED' AND NOT (
    NEW."cancelledBy" = NEW."recordedBy" OR EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."cancelledBy" AND p.role = 'ADMIN'
    )
  ) THEN
    RAISE EXCEPTION 'The Solicitor who recorded it or an Admin cancels it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_legal_payment_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_project_legal_payment_guard
  BEFORE INSERT OR UPDATE ON public.project_legal_payments
  FOR EACH ROW EXECUTE FUNCTION public.proplink_project_legal_payment_guard();
CREATE TRIGGER proplink_project_legal_payment_no_delete
  BEFORE DELETE ON public.project_legal_payments
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
ALTER TABLE public.project_legal_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_legal_payments FROM PUBLIC, anon, authenticated;

-- ── Project costs: an Admin may void the cost of a refunded invoice ─────
-- As in 20261119050000, plus one case: the voider may be an Admin when the
-- cost belongs to a refunded solicitor invoice.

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
  -- The only change: voiding once, with a reason, by the Agent or Solicitor.
  IF NEW."projectId" <> OLD."projectId" OR NEW.category <> OLD.category
     OR NEW.description <> OLD.description OR NEW."amountGBP" <> OLD."amountGBP"
     OR NEW."incurredOn" <> OLD."incurredOn" OR NEW."recordedBy" <> OLD."recordedBy"
     OR NEW."createdAt" <> OLD."createdAt" OR OLD."voidedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A cost is never edited; void it and record it again'
      USING ERRCODE = 'check_violation';
  END IF;
  -- ADR-087: a card-paid invoice's cost goes only with a refund.
  IF EXISTS (
    SELECT 1 FROM public.solicitor_invoices i
    WHERE i."costId" = NEW.id AND i.status <> 'REFUNDED'
  ) THEN
    RAISE EXCEPTION 'This cost is a paid invoice; it is voided by a refund'
      USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(public.proplink_project_role(NEW."projectId", NEW."voidedBy"), '') NOT IN ('SOLICITOR', 'AGENT')
     AND NOT (
       -- ADR-087: an Admin voids the cost of an invoice they refunded.
       EXISTS (
         SELECT 1 FROM public.profiles p WHERE p.id = NEW."voidedBy" AND p.role = 'ADMIN'
       ) AND EXISTS (
         SELECT 1 FROM public.solicitor_invoices i
         WHERE i."costId" = NEW.id AND i.status = 'REFUNDED'
       )
     ) THEN
    RAISE EXCEPTION 'The project''s Agent or Solicitor voids costs' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_cost_guard() FROM PUBLIC, anon, authenticated;
