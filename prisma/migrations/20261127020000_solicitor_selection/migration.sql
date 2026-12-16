-- ADR-086 Phase S3 (OD-41): who chooses the Solicitor. The Lead Investor
-- chooses an approved firm for the investors and declares any link to it;
-- the Agent may confirm they have no link or raise a specific conflict;
-- the Admin appoints from that choice (or rejects it with a reason); any
-- other appointment, or one over a raised conflict, needs a recorded reason.
-- The Solicitor confirms they have no conflict of interest when accepting
-- and may give a fee quote (paid outside PropLink, Q19). Additive only: one
-- new table, four new columns, and the appointment guard replaced by a
-- version with these rules.
-- Rollback: rollback.sql in this directory.

CREATE TYPE public."SolicitorSelectionStatus" AS ENUM ('PROPOSED', 'APPOINTED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE public."SolicitorAgentResponse" AS ENUM ('NO_LINK', 'CONFLICT');

CREATE TABLE public.solicitor_selections (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "firmId" UUID NOT NULL,
    "proposedBy" UUID NOT NULL,
    "leadHasLink" BOOLEAN NOT NULL,
    "leadLinkNote" TEXT,
    "note" TEXT,
    "status" public."SolicitorSelectionStatus" NOT NULL DEFAULT 'PROPOSED',
    "agentResponse" public."SolicitorAgentResponse",
    "agentNote" TEXT,
    "agentRespondedAt" TIMESTAMP(3),
    "agentRespondedBy" UUID,
    "decidedAt" TIMESTAMP(3),
    "decidedBy" UUID,
    "decisionNote" TEXT,
    "appointmentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "solicitor_selections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT solicitor_selections_text CHECK (
      ("leadLinkNote" IS NULL OR length(btrim("leadLinkNote")) BETWEEN 3 AND 500) AND
      ("note" IS NULL OR length(btrim("note")) BETWEEN 3 AND 500) AND
      ("agentNote" IS NULL OR length(btrim("agentNote")) BETWEEN 3 AND 1000) AND
      ("decisionNote" IS NULL OR length(btrim("decisionNote")) BETWEEN 3 AND 500)
    ),
    CONSTRAINT solicitor_selections_fields CHECK (
      -- A declared link is described.
      ("leadHasLink" = ("leadLinkNote" IS NOT NULL)) AND
      -- The Agent's answer is complete, and a conflict is explained.
      (("agentResponse" IS NULL) = ("agentRespondedAt" IS NULL)) AND
      (("agentResponse" IS NULL) = ("agentRespondedBy" IS NULL)) AND
      ("agentResponse" IS DISTINCT FROM 'CONFLICT' OR "agentNote" IS NOT NULL) AND
      -- Every ending is recorded; a rejection has a reason; an appointment
      -- names the appointment it made.
      (("status" = 'PROPOSED') = ("decidedAt" IS NULL)) AND
      (("decidedAt" IS NULL) = ("decidedBy" IS NULL)) AND
      ("status" <> 'REJECTED' OR "decisionNote" IS NOT NULL) AND
      (("status" = 'APPOINTED') = ("appointmentId" IS NOT NULL))
    )
);
-- One open choice per project.
CREATE UNIQUE INDEX "solicitor_selections_one_open"
  ON public.solicitor_selections ("projectId") WHERE "status" = 'PROPOSED';
CREATE UNIQUE INDEX "solicitor_selections_appointmentId_key"
  ON public.solicitor_selections ("appointmentId") WHERE "appointmentId" IS NOT NULL;
CREATE INDEX "solicitor_selections_projectId_idx" ON public.solicitor_selections ("projectId");
ALTER TABLE public.solicitor_selections
  ADD CONSTRAINT "solicitor_selections_projectId_fkey" FOREIGN KEY ("projectId")
  REFERENCES public.investor_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_selections
  ADD CONSTRAINT "solicitor_selections_firmId_fkey" FOREIGN KEY ("firmId")
  REFERENCES public.solicitor_firms(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_selections
  ADD CONSTRAINT "solicitor_selections_proposedBy_fkey" FOREIGN KEY ("proposedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_selections
  ADD CONSTRAINT "solicitor_selections_agentRespondedBy_fkey" FOREIGN KEY ("agentRespondedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_selections
  ADD CONSTRAINT "solicitor_selections_decidedBy_fkey" FOREIGN KEY ("decidedBy")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.solicitor_selections
  ADD CONSTRAINT "solicitor_selections_appointmentId_fkey" FOREIGN KEY ("appointmentId")
  REFERENCES public.project_solicitors(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION public.proplink_solicitor_selection_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PROPOSED' OR NEW."agentResponse" IS NOT NULL OR NEW."decidedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'A choice starts open and unanswered' USING ERRCODE = 'check_violation';
    END IF;
    -- Lock the project so the "no live Solicitor" test cannot race.
    PERFORM 1 FROM public.investor_projects pr WHERE pr.id = NEW."projectId" FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr."leadInvestorId" = NEW."proposedBy"
        AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'The project''s Lead Investor chooses the firm' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.solicitor_firms f WHERE f.id = NEW."firmId" AND f.status = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'Choose an approved firm' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s."projectId" = NEW."projectId" AND s.status IN ('INVITED', 'ACTIVE')
    ) THEN
      RAISE EXCEPTION 'The project already has a Solicitor' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW."firmId" <> OLD."firmId"
     OR NEW."proposedBy" <> OLD."proposedBy" OR NEW."leadHasLink" <> OLD."leadHasLink"
     OR NEW."leadLinkNote" IS DISTINCT FROM OLD."leadLinkNote"
     OR NEW.note IS DISTINCT FROM OLD.note OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A choice cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'PROPOSED' THEN
    RAISE EXCEPTION 'A decided choice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  -- The Agent answers once, as the project's Agent, while the choice is open.
  IF OLD."agentResponse" IS NOT NULL AND (
       NEW."agentResponse" IS DISTINCT FROM OLD."agentResponse"
       OR NEW."agentNote" IS DISTINCT FROM OLD."agentNote"
       OR NEW."agentRespondedAt" IS DISTINCT FROM OLD."agentRespondedAt"
       OR NEW."agentRespondedBy" IS DISTINCT FROM OLD."agentRespondedBy") THEN
    RAISE EXCEPTION 'The Agent has already answered' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."agentResponse" IS NULL AND NEW."agentResponse" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.investor_projects pr
    WHERE pr.id = NEW."projectId" AND pr."agentId" = NEW."agentRespondedBy"
  ) THEN
    RAISE EXCEPTION 'Only the project''s Agent answers' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."agentResponse" IS NULL AND NEW."agentResponse" IS NULL
     AND NEW."agentNote" IS DISTINCT FROM OLD."agentNote" THEN
    RAISE EXCEPTION 'The Agent''s note comes with their answer' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'WITHDRAWN' AND NEW."decidedBy" <> NEW."proposedBy" THEN
    RAISE EXCEPTION 'Only the Lead Investor withdraws their choice' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('APPOINTED', 'REJECTED') AND NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."decidedBy" AND p.role = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'Admin appoints or rejects' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'APPOINTED' AND NOT EXISTS (
    SELECT 1 FROM public.project_solicitors s
    WHERE s.id = NEW."appointmentId" AND s."projectId" = NEW."projectId"
      AND s."firmId" = NEW."firmId"
  ) THEN
    RAISE EXCEPTION 'The appointment must be this project''s, from the chosen firm' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_solicitor_selection_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_solicitor_selection_guard
  BEFORE INSERT OR UPDATE ON public.solicitor_selections
  FOR EACH ROW EXECUTE FUNCTION public.proplink_solicitor_selection_guard();
CREATE TRIGGER proplink_solicitor_selection_no_delete
  BEFORE DELETE ON public.solicitor_selections
  FOR EACH ROW EXECUTE FUNCTION public.proplink_refuse_change();
ALTER TABLE public.solicitor_selections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.solicitor_selections FROM PUBLIC, anon, authenticated;

-- ── The appointment records the Solicitor's confirmation and fee quote ──

ALTER TABLE public.project_solicitors
  ADD COLUMN "conflictConfirmedAt" TIMESTAMP(3),
  ADD COLUMN "feeQuoteGBP" BIGINT,
  ADD COLUMN "feeQuoteNote" TEXT,
  ADD COLUMN "appointedDirectlyReason" TEXT;
ALTER TABLE public.project_solicitors ADD CONSTRAINT project_solicitors_quote CHECK (
  ("feeQuoteGBP" IS NULL OR "feeQuoteGBP" BETWEEN 0 AND 100000000000) AND
  ("feeQuoteNote" IS NULL OR length(btrim("feeQuoteNote")) BETWEEN 3 AND 500) AND
  ("appointedDirectlyReason" IS NULL OR length(btrim("appointedDirectlyReason")) BETWEEN 3 AND 500) AND
  ("feeQuoteGBP" IS NULL OR "conflictConfirmedAt" IS NOT NULL) AND
  ("feeQuoteNote" IS NULL OR "conflictConfirmedAt" IS NOT NULL)
);

-- The appointment guard: as in 20261127010000, plus the S3 rules (the
-- appointment follows the Lead Investor's choice or a recorded reason; the
-- Solicitor's conflict confirmation is required to accept and, with the
-- fee quote, cannot change afterwards).
CREATE OR REPLACE FUNCTION public.proplink_project_solicitor_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_firm_name TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'INVITED' THEN
      RAISE EXCEPTION 'A Solicitor starts as an invitation' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."invitedBy" AND p.role = 'ADMIN'
    ) THEN
      RAISE EXCEPTION 'Admin invites Solicitors' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id = NEW."projectId" AND pr.status NOT IN ('SOLD', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'Solicitors are appointed to live projects' USING ERRCODE = 'check_violation';
    END IF;
    SELECT f.name INTO v_firm_name
    FROM public.solicitor_firms f
    WHERE f.id = NEW."firmId" AND f.status = 'APPROVED';
    IF v_firm_name IS NULL THEN
      RAISE EXCEPTION 'Solicitors are appointed from an approved firm' USING ERRCODE = 'check_violation';
    END IF;
    NEW.firm := v_firm_name;
    -- S3: the Solicitor's confirmation and quote come from the Solicitor.
    IF NEW."conflictConfirmedAt" IS NOT NULL OR NEW."feeQuoteGBP" IS NOT NULL
       OR NEW."feeQuoteNote" IS NOT NULL THEN
      RAISE EXCEPTION 'The Solicitor confirms and quotes when accepting' USING ERRCODE = 'check_violation';
    END IF;
    -- S3: appointed from the Lead Investor's open choice of this firm (with
    -- no conflict raised by the Agent), or with a recorded reason.
    IF NEW."appointedDirectlyReason" IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.solicitor_selections c
      WHERE c."projectId" = NEW."projectId" AND c.status = 'PROPOSED'
        AND c."firmId" = NEW."firmId"
        AND c."agentResponse" IS DISTINCT FROM 'CONFLICT'
    ) THEN
      RAISE EXCEPTION 'Appoint from the Lead Investor''s choice, or record a reason' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."profileId" IS NOT NULL THEN
      PERFORM 1 FROM public.profiles p WHERE p.id = NEW."profileId" FOR UPDATE;
      IF NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = NEW."profileId" AND p.role = 'SOLICITOR' AND p.active
      ) THEN
        RAISE EXCEPTION 'Only an active Solicitor account can be instructed' USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.project_solicitors s
        WHERE s."profileId" = NEW."profileId" AND s."firmId" <> NEW."firmId"
          AND s.status IN ('INVITED', 'ACTIVE', 'CLOSED')
      ) THEN
        RAISE EXCEPTION 'A Solicitor works for one firm' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."projectId" <> OLD."projectId" OR NEW.email <> OLD.email
     OR NEW."invitedBy" <> OLD."invitedBy" OR NEW."invitedAt" <> OLD."invitedAt"
     OR NEW."firmId" <> OLD."firmId" OR NEW.firm <> OLD.firm
     OR NEW."appointedDirectlyReason" IS DISTINCT FROM OLD."appointedDirectlyReason"
     OR (OLD."profileId" IS NOT NULL AND NEW."profileId" IS DISTINCT FROM OLD."profileId") THEN
    RAISE EXCEPTION 'A Solicitor appointment cannot be moved' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'INVITED' AND NEW.status IN ('ACTIVE', 'REVOKED')) OR
    (OLD.status = 'ACTIVE' AND NEW.status = 'CLOSED')
  ) THEN
    RAISE EXCEPTION 'Solicitor cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('CLOSED', 'REVOKED') THEN
    RAISE EXCEPTION 'A closed Solicitor appointment cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'ACTIVE' AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = NEW."profileId" AND p.role = 'SOLICITOR' AND p.active
  ) THEN
    RAISE EXCEPTION 'The account must be a Solicitor' USING ERRCODE = 'check_violation';
  END IF;
  -- S3: the confirmation and quote are given while invited, then fixed.
  IF OLD.status <> 'INVITED' AND (
       NEW."conflictConfirmedAt" IS DISTINCT FROM OLD."conflictConfirmedAt"
       OR NEW."feeQuoteGBP" IS DISTINCT FROM OLD."feeQuoteGBP"
       OR NEW."feeQuoteNote" IS DISTINCT FROM OLD."feeQuoteNote") THEN
    RAISE EXCEPTION 'The confirmation and fee quote are fixed once accepted' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'INVITED' AND NEW.status = 'ACTIVE' THEN
    IF NEW."conflictConfirmedAt" IS NULL THEN
      RAISE EXCEPTION 'The Solicitor confirms they have no conflict of interest' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.solicitor_firms f WHERE f.id = NEW."firmId" AND f.status = 'APPROVED'
    ) THEN
      RAISE EXCEPTION 'This firm is not approved at the moment' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM 1 FROM public.profiles p WHERE p.id = NEW."profileId" FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.project_solicitors s
      WHERE s."profileId" = NEW."profileId" AND s.id <> NEW.id
        AND s."firmId" <> NEW."firmId" AND s.status IN ('ACTIVE', 'CLOSED')
    ) THEN
      RAISE EXCEPTION 'A Solicitor works for one firm' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."endedBy" IS NOT NULL AND NOT (
    EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."endedBy" AND p.role = 'ADMIN'
    ) OR (
      -- The instructed person declines their own instruction.
      OLD.status = 'INVITED' AND NEW.status = 'REVOKED'
      AND OLD."profileId" IS NOT NULL AND NEW."endedBy" = OLD."profileId"
    )
  ) THEN
    RAISE EXCEPTION 'Admin closes Solicitor accounts' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_project_solicitor_guard() FROM PUBLIC, anon, authenticated;
