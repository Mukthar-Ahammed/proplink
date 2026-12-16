-- Rollback for 20261217000000_reputation (ADR-104). Refuses while appeals,
-- badges or complaint outcomes exist, so no record is lost silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.review_appeals)
     OR EXISTS (SELECT 1 FROM public.member_badges)
     OR EXISTS (SELECT 1 FROM public.cases WHERE "outcome" IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.reviews WHERE "aiCheckedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Reputation records exist; export them before rolling back';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS proplink_member_badge_guard ON public.member_badges;
DROP FUNCTION IF EXISTS public.proplink_member_badge_guard();
DROP TABLE IF EXISTS public.member_badges;

-- Restore the review functions from 20261119100000_phase5_reviews.
-- Is (reviewer → subject) a qualifying pair for this interaction?
CREATE OR REPLACE FUNCTION public.proplink_review_eligible(
  p_reviewer uuid, p_subject uuid, p_context public."ReviewContext", p_context_id text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  project_row record;
  reviewer_binding boolean;
BEGIN
  IF p_reviewer IS NULL OR p_subject IS NULL OR p_reviewer = p_subject THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_reviewer AND active) THEN
    RETURN false;
  END IF;

  IF p_context = 'MANDATE' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.mandates m
      JOIN public.landlord_listings l ON l.id = m."listingId"
      JOIN public.profiles rp ON rp.id = p_reviewer
      WHERE m.id::text = p_context_id
        AND m.status = 'CLOSED'
        AND l."ownerId" = p_reviewer
        AND rp.role = 'LANDLORD'
        AND m."agentId" = p_subject
    );
  END IF;

  IF p_context = 'PROJECT' THEN
    SELECT p.id, p."agentId", p."leadInvestorId", p.status::text AS status
      INTO project_row
      FROM public.investor_projects p
      WHERE p.id::text = p_context_id;
    IF NOT FOUND OR project_row.status <> 'SOLD' THEN
      RETURN false;
    END IF;
    reviewer_binding := EXISTS (
      SELECT 1 FROM public.project_pledges pl
      WHERE pl."projectId" = project_row.id
        AND pl."investorId" = p_reviewer
        AND pl.status = 'BINDING'
    );
    -- Lead → Agent
    IF project_row."leadInvestorId" IS NOT DISTINCT FROM p_reviewer THEN
      RETURN p_subject = project_row."agentId";
    END IF;
    -- Co-Investor → Lead or Agent
    IF reviewer_binding THEN
      RETURN p_subject = project_row."agentId"
          OR p_subject IS NOT DISTINCT FROM project_row."leadInvestorId";
    END IF;
    RETURN false;
  END IF;

  IF p_context = 'PURCHASE' THEN
    RETURN EXISTS (
      SELECT 1
      FROM public."Deal" d
      JOIN public."Offer" o ON o.id = d."offerId"
      JOIN public."Property" pr ON pr.id = d."propertyId"
      JOIN public."AgentProfile" ap ON ap.id = pr."agentProfileId"
      JOIN public.profiles rp ON rp."legacyUserId" = o."buyerUserId"
      JOIN public.profiles sp ON sp."legacyUserId" = ap."userId"
      WHERE d.id = p_context_id
        AND d.stage = 'COMPLETED'
        AND rp.id = p_reviewer
        AND rp.role = 'BUYER'
        AND sp.id = p_subject
    );
  END IF;

  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_review_eligible(uuid, uuid, public."ReviewContext", text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.proplink_review_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Reviews are kept; Admin hides them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT public.proplink_review_eligible(NEW."reviewerId", NEW."subjectId", NEW."contextType", NEW."contextId") THEN
      RAISE EXCEPTION 'Reviews come only from a completed, qualifying interaction'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'PENDING' OR NEW.reply IS NOT NULL THEN
      RAISE EXCEPTION 'A review starts pending moderation, without a reply'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."reviewerId" <> OLD."reviewerId" OR NEW."subjectId" <> OLD."subjectId"
     OR NEW."contextType" <> OLD."contextType" OR NEW."contextId" <> OLD."contextId"
     OR NEW.rating <> OLD.rating OR NEW.body <> OLD.body OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A review''s author, subject, rating and text are fixed'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status <> OLD.status THEN
    IF NOT (
      (OLD.status = 'PENDING' AND NEW.status IN ('PUBLISHED', 'REJECTED')) OR
      (OLD.status = 'PUBLISHED' AND NEW.status = 'HIDDEN') OR
      (OLD.status = 'HIDDEN' AND NEW.status = 'PUBLISHED')
    ) THEN
      RAISE EXCEPTION 'Review cannot move from % to %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles a WHERE a.id = NEW."moderatedBy" AND a.role = 'ADMIN' AND a.active
    ) THEN
      RAISE EXCEPTION 'Only an Admin moderates reviews' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."moderatedBy" IS DISTINCT FROM OLD."moderatedBy" OR NEW."moderatedAt" IS DISTINCT FROM OLD."moderatedAt" THEN
    RAISE EXCEPTION 'Moderation fields change only with the status' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.reply IS DISTINCT FROM OLD.reply OR NEW."repliedAt" IS DISTINCT FROM OLD."repliedAt" THEN
    IF OLD.reply IS NOT NULL THEN
      RAISE EXCEPTION 'A reply is posted once' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'PUBLISHED' THEN
      RAISE EXCEPTION 'Replies go on published reviews' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  NEW."updatedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_review_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS proplink_review_appeal_guard ON public.review_appeals;
DROP FUNCTION IF EXISTS public.proplink_review_appeal_guard();
DROP TABLE IF EXISTS public.review_appeals;

DROP TRIGGER IF EXISTS proplink_review_ai_guard ON public.reviews;
DROP FUNCTION IF EXISTS public.proplink_review_ai_guard();
ALTER TABLE public.reviews DROP CONSTRAINT IF EXISTS reviews_ai_complete;
ALTER TABLE public.reviews
  DROP COLUMN IF EXISTS "aiSummary",
  DROP COLUMN IF EXISTS "aiAbuse",
  DROP COLUMN IF EXISTS "aiSuggestedRating",
  DROP COLUMN IF EXISTS "aiReason",
  DROP COLUMN IF EXISTS "aiCheckedAt";

DROP INDEX IF EXISTS public.cases_upheld_subject;
ALTER TABLE public.cases DROP CONSTRAINT IF EXISTS cases_outcome_member_resolved;
ALTER TABLE public.cases DROP COLUMN IF EXISTS "outcome";

DROP TYPE IF EXISTS public."BadgeKind";
DROP TYPE IF EXISTS public."ReviewAppealStatus";
DROP TYPE IF EXISTS public."CaseOutcome";
