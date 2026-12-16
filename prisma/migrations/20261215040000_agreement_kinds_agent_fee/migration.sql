-- ADR-101 (Brief v3.0 §4 steps 10 and 13, §8):
-- 1. Agreement kinds: besides the project agreement (all parties, profit
--    shares; what settlement reads), the Solicitor prepares the four pair
--    agreements the brief names: landlord-agent, landlord-investor,
--    agent-investor, investor-co-investor. One of each kind out for
--    signature at a time.
-- 2. Agent pay: the Agent's sales fee (a percentage of the sale price or a
--    fixed sum) is fixed in the project agreement; the sale record deducts it
--    before net profit. The Agent's profit bonus stays their share in the
--    project agreement. Additive.
CREATE TYPE public."AgreementKind" AS ENUM
  ('PROJECT', 'LANDLORD_AGENT', 'LANDLORD_INVESTOR', 'AGENT_INVESTOR', 'INVESTOR_CO_INVESTOR');

ALTER TABLE public.project_agreements
  ADD COLUMN kind public."AgreementKind" NOT NULL DEFAULT 'PROJECT',
  ADD COLUMN "agentSalesFeeBasisPoints" integer,
  ADD COLUMN "agentSalesFeeGBP" bigint,
  ADD CONSTRAINT project_agreements_agent_fee CHECK (
    ("agentSalesFeeBasisPoints" IS NULL OR "agentSalesFeeBasisPoints" BETWEEN 1 AND 1000)
    AND ("agentSalesFeeGBP" IS NULL OR "agentSalesFeeGBP" BETWEEN 1 AND 10000000000)
    AND NOT ("agentSalesFeeBasisPoints" IS NOT NULL AND "agentSalesFeeGBP" IS NOT NULL)
    AND (kind = 'PROJECT' OR ("agentSalesFeeBasisPoints" IS NULL AND "agentSalesFeeGBP" IS NULL))
  );

DROP INDEX public."project_agreements_one_sent";
CREATE UNIQUE INDEX "project_agreements_one_sent"
  ON public.project_agreements ("projectId", kind) WHERE "status" = 'SENT';

CREATE OR REPLACE FUNCTION public.proplink_agreement_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  share_total BIGINT;
  n_landlord BIGINT;
  n_agent BIGINT;
  n_investor BIGINT;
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
     OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt"
     OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'An agreement''s identity cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'DRAFT' AND (
       NEW.title <> OLD.title OR NEW."draftFileId" <> OLD."draftFileId"
       OR NEW."lossAllocation" <> OLD."lossAllocation"
       OR NEW."cancellationPaymentGBP" IS DISTINCT FROM OLD."cancellationPaymentGBP"
       OR NEW."cancellationTerms" IS DISTINCT FROM OLD."cancellationTerms"
       OR NEW."otherTerms" IS DISTINCT FROM OLD."otherTerms"
       OR NEW."agentSalesFeeBasisPoints" IS DISTINCT FROM OLD."agentSalesFeeBasisPoints"
       OR NEW."agentSalesFeeGBP" IS DISTINCT FROM OLD."agentSalesFeeGBP") THEN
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

  IF NEW.status = 'SENT' AND OLD.status = 'DRAFT' AND NEW.kind <> 'PROJECT' THEN
    -- ADR-101: a pair agreement carries no profit shares and names exactly
    -- its pair (the Lead among the investors for investor-co-investor).
    IF EXISTS (
      SELECT 1 FROM public.agreement_parties WHERE "agreementId" = NEW.id AND "sharePpm" <> 0
    ) THEN
      RAISE EXCEPTION 'A pair agreement carries no profit shares' USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*) FILTER (WHERE "partyRole" = 'LANDLORD'),
           count(*) FILTER (WHERE "partyRole" = 'AGENT'),
           count(*) FILTER (WHERE "partyRole" = 'INVESTOR')
      INTO n_landlord, n_agent, n_investor
      FROM public.agreement_parties WHERE "agreementId" = NEW.id;
    IF (NEW.kind = 'LANDLORD_AGENT' AND NOT (n_landlord = 1 AND n_agent = 1 AND n_investor = 0))
       OR (NEW.kind = 'LANDLORD_INVESTOR' AND NOT (n_landlord = 1 AND n_agent = 0 AND n_investor >= 1))
       OR (NEW.kind = 'AGENT_INVESTOR' AND NOT (n_landlord = 0 AND n_agent = 1 AND n_investor >= 1))
       OR (NEW.kind = 'INVESTOR_CO_INVESTOR' AND NOT (
             n_landlord = 0 AND n_agent = 0 AND n_investor >= 2 AND EXISTS (
               SELECT 1 FROM public.agreement_parties ap
               JOIN public.investor_projects pr ON pr.id = NEW."projectId"
               WHERE ap."agreementId" = NEW.id AND ap."profileId" = pr."leadInvestorId"
             )))
    THEN
      RAISE EXCEPTION 'The parties do not match this kind of agreement' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.agreement_parties
      WHERE "agreementId" = NEW.id AND "providerSignerId" IS NULL
    ) THEN
      RAISE EXCEPTION 'Every party needs a signer id' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'SENT' AND OLD.status = 'DRAFT' AND NEW.kind = 'PROJECT' THEN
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

-- Sale record: the Agent's sales fee comes off before net profit.
ALTER TABLE public.project_sales
  ADD COLUMN "agentFeeGBP" bigint NOT NULL DEFAULT 0;
ALTER TABLE public.project_sales DROP CONSTRAINT project_sales_money;
ALTER TABLE public.project_sales ADD CONSTRAINT project_sales_money CHECK (
  "salePriceGBP" BETWEEN 1 AND 100000000000000 AND
  "purchaseGBP" BETWEEN 0 AND 100000000000000 AND
  "totalCostsGBP" BETWEEN 0 AND 100000000000000 AND
  "agentFeeGBP" BETWEEN 0 AND 100000000000000 AND
  "netProfitGBP" = "salePriceGBP" - "purchaseGBP" - "totalCostsGBP" - "agentFeeGBP"
);

-- The fee must be the one in the latest signed project agreement (none: 0).
CREATE OR REPLACE FUNCTION public.proplink_project_sale_agent_fee()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  fee_bp integer;
  fee_gbp bigint;
  expected bigint := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."agentFeeGBP" <> OLD."agentFeeGBP" THEN
      RAISE EXCEPTION 'A sale record is fixed once recorded' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT a."agentSalesFeeBasisPoints", a."agentSalesFeeGBP" INTO fee_bp, fee_gbp
    FROM public.project_agreements a
   WHERE a."projectId" = NEW."projectId" AND a.kind = 'PROJECT' AND a.status = 'SIGNED'
   ORDER BY a.version DESC LIMIT 1;
  IF fee_bp IS NOT NULL THEN
    expected := (NEW."salePriceGBP" * fee_bp) / 10000;
  ELSIF fee_gbp IS NOT NULL THEN
    expected := fee_gbp;
  END IF;
  IF NEW."agentFeeGBP" <> expected THEN
    RAISE EXCEPTION 'The Agent''s sales fee must be the one in the signed agreement'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_sale_agent_fee() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_project_sale_agent_fee
  BEFORE INSERT OR UPDATE ON public.project_sales
  FOR EACH ROW EXECUTE FUNCTION public.proplink_project_sale_agent_fee();
