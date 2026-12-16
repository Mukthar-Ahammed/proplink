-- ADR-100 (Brief v3.0 §6 "Who can chat with the solicitor", §9; Confirmed):
-- each party of a project (Landlord, Agent, Lead Investor, Co-Investor,
-- Buyer) may have a one-to-one chat with that project's appointed Solicitor,
-- only after appointment, never with another project's Solicitor. Chats still
-- open only with Admin authorisation (ADR-096). Additive.
ALTER TYPE public."ChatPairType" ADD VALUE IF NOT EXISTS 'SOLICITOR_PARTY';

CREATE OR REPLACE FUNCTION public.proplink_chat_thread_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."contextType" <> OLD."contextType" OR NEW."contextId" <> OLD."contextId"
       OR NEW."pairType" <> OLD."pairType" OR NEW."participantA" <> OLD."participantA"
       OR NEW."participantB" <> OLD."participantB" THEN
      RAISE EXCEPTION 'Thread context and participants cannot change'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."contextType" = 'PROJECT' AND NEW."pairType" = 'SOLICITOR_PARTY' THEN
    -- ADR-100 (Brief §6, §9): a party of the project with that project's
    -- ACTIVE Solicitor only, never a Solicitor of another project.
    IF NEW."contextId" !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Project chats need a project' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.project_solicitors s
      JOIN public.profiles p ON p.id = s."profileId"
      JOIN public.investor_projects pr ON pr.id = s."projectId"
      WHERE s."projectId" = NEW."contextId"::uuid AND s."profileId" = NEW."participantA"
        AND s.status = 'ACTIVE' AND p.role = 'SOLICITOR' AND p.active AND pr.status <> 'CLOSED'
    ) THEN
      RAISE EXCEPTION 'A Solicitor chat needs the project''s appointed Solicitor'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW."participantB" AND p.active
        AND p.role IN ('LANDLORD', 'AGENT', 'INVESTOR', 'BUYER')
    ) OR NOT (
      EXISTS (
        SELECT 1 FROM public.investor_projects pr
        JOIN public.landlord_listings l ON l.id = pr."listingId"
        WHERE pr.id = NEW."contextId"::uuid
          AND NEW."participantB" IN (pr."agentId", pr."leadInvestorId", l."ownerId")
      )
      OR public.proplink_project_member(NEW."contextId"::uuid, NEW."participantB")
      OR EXISTS (
        SELECT 1 FROM public.project_retail_listings rl
        JOIN public."Offer" o ON o."propertyId" = rl."propertyId" AND o.status = 'ACCEPTED'
        JOIN public.profiles p ON p."legacyUserId" = o."buyerUserId"
        WHERE rl."projectId" = NEW."contextId"::uuid AND p.id = NEW."participantB"
      )
    ) THEN
      RAISE EXCEPTION 'A Solicitor chat is with a party of the same project'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."contextType" = 'PROJECT' THEN
    IF NEW."contextId" !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Project chats need a project' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = NEW."participantB" AND p.role = 'INVESTOR'
    ) OR NOT public.proplink_project_member(NEW."contextId"::uuid, NEW."participantB") THEN
      RAISE EXCEPTION 'Project chats are with the project''s investors'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."pairType" = 'AGENT_INVESTOR' AND NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id::text = NEW."contextId" AND pr."agentId" = NEW."participantA"
        AND pr.status <> 'CLOSED'
    ) THEN
      RAISE EXCEPTION 'An Agent-Investor chat needs the project''s Agent'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."pairType" = 'LEAD_CO_INVESTOR' AND NOT EXISTS (
      SELECT 1 FROM public.investor_projects pr
      WHERE pr.id::text = NEW."contextId" AND pr."leadInvestorId" = NEW."participantA"
        AND pr."leadInvestorId" <> NEW."participantB" AND pr.status <> 'CLOSED'
    ) THEN
      RAISE EXCEPTION 'A Lead-Co-Investor chat needs the project''s Lead'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."contextType" = 'PRIVATE_LISTING' AND NOT (
    EXISTS (
      SELECT 1 FROM public.landlord_listings l JOIN public.profiles p ON p.id = l."ownerId"
      WHERE l.id::text = NEW."contextId" AND l."ownerId" = NEW."participantA" AND p.role = 'LANDLORD'
    ) AND EXISTS (
      SELECT 1 FROM public.agent_proposals pr JOIN public.profiles p ON p.id = pr."agentId"
      WHERE pr."listingId"::text = NEW."contextId" AND pr."agentId" = NEW."participantB"
        AND p.role = 'AGENT'
    )
  ) THEN
    RAISE EXCEPTION 'A Landlord-Agent chat needs the listing''s Landlord and an Agent who sent a proposal'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."contextType" = 'RETAIL_LISTING' AND NOT (
    EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = NEW."participantA" AND p.role = 'BUYER'
    ) AND EXISTS (
      SELECT 1 FROM public."Property" pr
      JOIN public."AgentProfile" ap ON ap.id = pr."agentProfileId"
      JOIN public.profiles p ON p."legacyUserId" = ap."userId"
      WHERE pr.id = NEW."contextId" AND p.id = NEW."participantB" AND p.role = 'AGENT'
    )
  ) THEN
    RAISE EXCEPTION 'A Buyer-Agent chat needs a Buyer and the listing''s Agent'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_chat_thread_guard() FROM PUBLIC, anon, authenticated;

-- The pair matrix gains Solicitor chats on projects (compared as text: a
-- value added above cannot be used as an enum literal in the same run).
ALTER TABLE public.chat_threads DROP CONSTRAINT chat_threads_pair_matrix;
ALTER TABLE public.chat_threads ADD CONSTRAINT chat_threads_pair_matrix CHECK (
  ("contextType" = 'PRIVATE_LISTING' AND "pairType"::text = 'LANDLORD_AGENT') OR
  ("contextType" = 'PROJECT' AND "pairType"::text IN ('AGENT_INVESTOR', 'LEAD_CO_INVESTOR', 'SOLICITOR_PARTY')) OR
  ("contextType" = 'RETAIL_LISTING' AND "pairType"::text = 'BUYER_AGENT')
);
