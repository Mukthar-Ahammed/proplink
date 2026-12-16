-- Rollback of 20261215040000_agreement_kinds_agent_fee. Refuses once a pair
-- agreement, an agreed sales fee or a sale with a fee exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_agreements
             WHERE kind <> 'PROJECT' OR "agentSalesFeeBasisPoints" IS NOT NULL OR "agentSalesFeeGBP" IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.project_sales WHERE "agentFeeGBP" <> 0) THEN
    RAISE EXCEPTION 'Agreement kinds or Agent sales fees are in use; keep this migration';
  END IF;
END $$;
DROP TRIGGER proplink_project_sale_agent_fee ON public.project_sales;
DROP FUNCTION public.proplink_project_sale_agent_fee();
ALTER TABLE public.project_sales DROP CONSTRAINT project_sales_money;
ALTER TABLE public.project_sales DROP COLUMN "agentFeeGBP";
ALTER TABLE public.project_sales ADD CONSTRAINT project_sales_money CHECK (
  "salePriceGBP" BETWEEN 1 AND 100000000000000 AND
  "purchaseGBP" BETWEEN 0 AND 100000000000000 AND
  "totalCostsGBP" BETWEEN 0 AND 100000000000000 AND
  "netProfitGBP" = "salePriceGBP" - "purchaseGBP" - "totalCostsGBP"
);
CREATE OR REPLACE FUNCTION public.proplink_agreement_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  share_total BIGINT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'An agreement starts as a draft' USING ERRCODE = 'check_violation';
    END IF;
    -- Prepared by the project's ACTIVE Solicitor, from their own clean upload.
    IF NOT EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s."projectId" = NEW."projectId" AND s."profileId" = NEW."createdBy"
        AND s.status = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'The project''s Solicitor prepares agreements' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.uploaded_files f
      WHERE f.id = NEW."draftFileId" AND f.status = 'AVAILABLE' AND f."ownerId" = NEW."createdBy"
        AND f."detectedType" = 'application/pdf'
    ) THEN
      RAISE EXCEPTION 'Attach the Solicitor''s own scanned PDF' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId"
        AND pr.status IN ('FUNDED', 'IN_WORKS', 'COMPLETED', 'LISTED_FOR_SALE')
    ) THEN
      RAISE EXCEPTION 'Agreements are prepared once the project is funded'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."projectId" <> OLD."projectId" OR NEW.version <> OLD.version
     OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'An agreement''s identity cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
       NEW.title <> OLD.title OR NEW."draftFileId" <> OLD."draftFileId"
       OR NEW."lossAllocation" <> OLD."lossAllocation"
       OR NEW."cancellationPaymentGBP" IS DISTINCT FROM OLD."cancellationPaymentGBP"
       OR NEW."cancellationTerms" IS DISTINCT FROM OLD."cancellationTerms"
       OR NEW."otherTerms" IS DISTINCT FROM OLD."otherTerms") THEN
    RAISE EXCEPTION 'Terms are fixed once the agreement is sent' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."envelopeId" IS NOT NULL AND (NEW."envelopeId" IS DISTINCT FROM OLD."envelopeId"
     OR NEW.provider IS DISTINCT FROM OLD.provider) THEN
    RAISE EXCEPTION 'The envelope cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."signedFileId" IS NOT NULL AND (NEW."signedFileId" IS DISTINCT FROM OLD."signedFileId"
     OR NEW."signedSha256" IS DISTINCT FROM OLD."signedSha256") THEN
    RAISE EXCEPTION 'A signed document cannot be replaced' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'DRAFT' AND NEW.status IN ('SENT', 'VOIDED')) OR
    (OLD.status = 'SENT' AND NEW.status IN ('SIGNED', 'DECLINED', 'EXPIRED', 'VOIDED'))
  ) THEN
    RAISE EXCEPTION 'Agreement cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('SIGNED', 'DECLINED', 'EXPIRED', 'VOIDED') THEN
    RAISE EXCEPTION 'A finished agreement cannot change' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status = 'SENT' AND OLD.status = 'DRAFT' THEN
    -- Shares add up to exactly 100%, every live pledge is a party, and every
    -- investor party's pledge is still live.
    SELECT COALESCE(sum("sharePpm"), 0) INTO share_total
      FROM public.agreement_parties WHERE "agreementId" = NEW.id;
    IF share_total <> 1000000 THEN
      RAISE EXCEPTION 'Shares must add up to 100%% (they add up to % ppm)', share_total
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.project_pledges pl
      WHERE pl."projectId" = NEW."projectId" AND pl.status IN ('PLEDGED', 'BINDING')
        AND NOT EXISTS (
          SELECT 1 FROM public.agreement_parties ap
          WHERE ap."agreementId" = NEW.id AND ap."pledgeId" = pl.id
        )
    ) OR EXISTS (
      SELECT 1 FROM public.agreement_parties ap
      JOIN public.project_pledges pl ON pl.id = ap."pledgeId"
      WHERE ap."agreementId" = NEW.id AND pl.status NOT IN ('PLEDGED', 'BINDING')
    ) THEN
      RAISE EXCEPTION 'Every live pledge, and only live pledges, must be in the agreement'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.agreement_parties
      WHERE "agreementId" = NEW.id AND "providerSignerId" IS NULL
    ) THEN
      RAISE EXCEPTION 'Every party needs a signer id' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'SIGNED' AND EXISTS (
    SELECT 1 FROM public.agreement_parties
    WHERE "agreementId" = NEW.id AND "signerStatus" <> 'SIGNED'
  ) THEN
    RAISE EXCEPTION 'Every party must have signed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agreement_guard() FROM PUBLIC, anon, authenticated;
DROP INDEX public."project_agreements_one_sent";
CREATE UNIQUE INDEX "project_agreements_one_sent"
  ON public.project_agreements ("projectId") WHERE "status" = 'SENT';
ALTER TABLE public.project_agreements
  DROP CONSTRAINT project_agreements_agent_fee,
  DROP COLUMN kind,
  DROP COLUMN "agentSalesFeeBasisPoints",
  DROP COLUMN "agentSalesFeeGBP";
DROP TYPE public."AgreementKind";
