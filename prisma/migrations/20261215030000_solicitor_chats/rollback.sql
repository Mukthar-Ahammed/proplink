-- Rollback of 20261215030000_solicitor_chats. Refuses while Solicitor chats
-- exist (their history would lose its rule). The enum value stays: Postgres
-- cannot drop one, and nothing uses it once the guard is restored.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.chat_threads WHERE "pairType"::text = 'SOLICITOR_PARTY') THEN
    RAISE EXCEPTION 'Solicitor chats exist; keep the guard that admits them';
  END IF;
END $$;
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
  IF NEW."contextType" = 'PROJECT' THEN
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

ALTER TABLE public.chat_threads DROP CONSTRAINT chat_threads_pair_matrix;
ALTER TABLE public.chat_threads ADD CONSTRAINT chat_threads_pair_matrix CHECK (
  ("contextType" = 'PRIVATE_LISTING' AND "pairType" = 'LANDLORD_AGENT') OR
  ("contextType" = 'PROJECT' AND "pairType" IN ('AGENT_INVESTOR', 'LEAD_CO_INVESTOR')) OR
  ("contextType" = 'RETAIL_LISTING' AND "pairType" = 'BUYER_AGENT')
);
