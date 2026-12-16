-- V3-5 tasks 3-9 (ADR-104; Brief v3.0 §5, §7, §10): reviews for every
-- project pair, AI review assistance with one appeal per review, upheld
-- complaints, and badges computed from system data. Additive only.

-- ── Enums ────────────────────────────────────────────────────────────────
CREATE TYPE public."CaseOutcome" AS ENUM ('UPHELD', 'NOT_UPHELD');
CREATE TYPE public."ReviewAppealStatus" AS ENUM ('OPEN', 'UPHELD', 'DISMISSED');
CREATE TYPE public."BadgeKind" AS ENUM ('MILESTONE', 'FAST_FINISHER', 'TOP_RATED', 'MONTHLY_TOP_10');

-- ── Complaints: an outcome on a resolved case about a member ────────────
ALTER TABLE public.cases ADD COLUMN "outcome" public."CaseOutcome";
ALTER TABLE public.cases ADD CONSTRAINT cases_outcome_member_resolved CHECK (
  "outcome" IS NULL
  OR ("subjectType" = 'USER' AND status IN ('RESOLVED', 'CLOSED'))
);
CREATE INDEX cases_upheld_subject ON public.cases ("subjectId", "resolvedAt")
  WHERE "outcome" = 'UPHELD';

-- ── Reviews: AI assistance, written once ─────────────────────────────────
ALTER TABLE public.reviews
  ADD COLUMN "aiSummary" text,
  ADD COLUMN "aiAbuse" boolean,
  ADD COLUMN "aiSuggestedRating" integer,
  ADD COLUMN "aiReason" text,
  ADD COLUMN "aiCheckedAt" timestamp(3);
ALTER TABLE public.reviews ADD CONSTRAINT reviews_ai_complete CHECK (
  ("aiCheckedAt" IS NULL AND "aiSummary" IS NULL AND "aiAbuse" IS NULL
     AND "aiSuggestedRating" IS NULL AND "aiReason" IS NULL)
  OR ("aiCheckedAt" IS NOT NULL AND "aiSummary" IS NOT NULL AND "aiAbuse" IS NOT NULL
     AND "aiSuggestedRating" BETWEEN 1 AND 5
     AND char_length("aiSummary") <= 500 AND char_length(coalesce("aiReason", '')) <= 500)
);

CREATE OR REPLACE FUNCTION public.proplink_review_ai_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."aiCheckedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'The AI check comes after the review is written' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."aiCheckedAt" IS NOT NULL AND (
       NEW."aiCheckedAt" IS DISTINCT FROM OLD."aiCheckedAt"
    OR NEW."aiSummary" IS DISTINCT FROM OLD."aiSummary"
    OR NEW."aiAbuse" IS DISTINCT FROM OLD."aiAbuse"
    OR NEW."aiSuggestedRating" IS DISTINCT FROM OLD."aiSuggestedRating"
    OR NEW."aiReason" IS DISTINCT FROM OLD."aiReason") THEN
    RAISE EXCEPTION 'The AI check is recorded once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_review_ai_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_review_ai_guard
  BEFORE INSERT OR UPDATE ON public.reviews
  FOR EACH ROW EXECUTE FUNCTION public.proplink_review_ai_guard();

-- ── Review appeals: one per review, decided once by a review moderator ──
CREATE TABLE public.review_appeals (
  "id"           uuid PRIMARY KEY,
  "reviewId"     uuid NOT NULL UNIQUE REFERENCES public.reviews(id) ON DELETE RESTRICT,
  "appellantId"  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "reason"       text NOT NULL CHECK (char_length("reason") BETWEEN 10 AND 2000),
  "status"       public."ReviewAppealStatus" NOT NULL DEFAULT 'OPEN',
  "decidedBy"    uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "decidedAt"    timestamp(3),
  "decisionNote" text CHECK ("decisionNote" IS NULL OR char_length("decisionNote") BETWEEN 3 AND 1000),
  "createdAt"    timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT review_appeals_decided CHECK (
    (status = 'OPEN' AND "decidedBy" IS NULL AND "decidedAt" IS NULL AND "decisionNote" IS NULL)
    OR (status <> 'OPEN' AND "decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL AND "decisionNote" IS NOT NULL)
  )
);
CREATE INDEX review_appeals_open ON public.review_appeals (status, "createdAt");
ALTER TABLE public.review_appeals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.review_appeals FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.proplink_review_appeal_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  review_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Review appeals are kept' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT r."reviewerId", r."subjectId", r.status::text AS status
      INTO review_row FROM public.reviews r WHERE r.id = NEW."reviewId";
    -- The member the review is about appeals a published review; the author
    -- appeals a rejected one.
    IF NOT FOUND OR NOT (
         (review_row.status = 'PUBLISHED' AND NEW."appellantId" = review_row."subjectId")
      OR (review_row.status = 'REJECTED' AND NEW."appellantId" = review_row."reviewerId")
    ) THEN
      RAISE EXCEPTION 'Only the member a published review is about, or the author of a rejected one, can appeal'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status <> 'OPEN' THEN
      RAISE EXCEPTION 'An appeal starts open' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."reviewId" <> OLD."reviewId" OR NEW."appellantId" <> OLD."appellantId"
     OR NEW.reason <> OLD.reason OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'An appeal is fixed once made' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'OPEN' THEN
    RAISE EXCEPTION 'An appeal is decided once' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status
     AND NOT public.proplink_has_admin_permission(NEW."decidedBy", 'REVIEW_MODERATION') THEN
    RAISE EXCEPTION 'Only a review moderator decides appeals' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_review_appeal_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_review_appeal_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.review_appeals
  FOR EACH ROW EXECUTE FUNCTION public.proplink_review_appeal_guard();

-- The review guard gains one move: REJECTED → PUBLISHED, only after an
-- upheld appeal by the author. Otherwise unchanged from 20261119100000.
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
      (OLD.status = 'HIDDEN' AND NEW.status = 'PUBLISHED') OR
      (OLD.status = 'REJECTED' AND NEW.status = 'PUBLISHED' AND EXISTS (
        SELECT 1 FROM public.review_appeals ra
        WHERE ra."reviewId" = OLD.id AND ra.status = 'UPHELD'
          AND ra."appellantId" = OLD."reviewerId"
      ))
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

-- ── Reviews for every project pair (Brief §10) ──────────────────────────
-- MANDATE (Landlord → Agent) and PURCHASE (Buyer → Agent) are unchanged.
-- PROJECT, once the project is sold:
--   Agent      → Lead, Co-Investors, Solicitor
--   Lead       → Agent, Solicitor
--   Co-Investor→ Agent, Lead, Solicitor
--   Solicitor  → Agent, Lead, Co-Investors
-- "Solicitor" is the project's Solicitor who served (ACTIVE or CLOSED).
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
  reviewer_is_agent boolean;
  reviewer_is_lead boolean;
  reviewer_is_co boolean;
  reviewer_is_solicitor boolean;
  subject_is_agent boolean;
  subject_is_lead boolean;
  subject_is_co boolean;
  subject_is_solicitor boolean;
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
    reviewer_is_agent := p_reviewer = project_row."agentId";
    reviewer_is_lead := p_reviewer IS NOT DISTINCT FROM project_row."leadInvestorId";
    reviewer_is_co := NOT reviewer_is_lead AND EXISTS (
      SELECT 1 FROM public.project_pledges pl
      WHERE pl."projectId" = project_row.id AND pl."investorId" = p_reviewer AND pl.status = 'BINDING'
    );
    reviewer_is_solicitor := EXISTS (
      SELECT 1 FROM public.project_solicitors ps
      WHERE ps."projectId" = project_row.id AND ps."profileId" = p_reviewer
        AND ps.status IN ('ACTIVE', 'CLOSED')
    );
    subject_is_agent := p_subject = project_row."agentId";
    subject_is_lead := p_subject IS NOT DISTINCT FROM project_row."leadInvestorId";
    subject_is_co := NOT subject_is_lead AND EXISTS (
      SELECT 1 FROM public.project_pledges pl
      WHERE pl."projectId" = project_row.id AND pl."investorId" = p_subject AND pl.status = 'BINDING'
    );
    subject_is_solicitor := EXISTS (
      SELECT 1 FROM public.project_solicitors ps
      WHERE ps."projectId" = project_row.id AND ps."profileId" = p_subject
        AND ps.status IN ('ACTIVE', 'CLOSED')
    );
    RETURN (reviewer_is_agent AND (subject_is_lead OR subject_is_co OR subject_is_solicitor))
        OR (reviewer_is_lead AND (subject_is_agent OR subject_is_solicitor))
        OR (reviewer_is_co AND (subject_is_agent OR subject_is_lead OR subject_is_solicitor))
        OR (reviewer_is_solicitor AND (subject_is_agent OR subject_is_lead OR subject_is_co));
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

-- ── Badges: computed by the server from system data ─────────────────────
CREATE TABLE public.member_badges (
  "id"            uuid PRIMARY KEY,
  "profileId"     uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  "kind"          public."BadgeKind" NOT NULL,
  -- MILESTONE: the number of projects; MONTHLY_TOP_10: yyyymm; otherwise 0.
  "level"         integer NOT NULL DEFAULT 0 CHECK ("level" >= 0),
  -- MONTHLY_TOP_10: AGENT, SOLICITOR or LEAD_INVESTOR; otherwise null.
  "board"         text CHECK ("board" IS NULL OR "board" IN ('AGENT', 'SOLICITOR', 'LEAD_INVESTOR')),
  "awardedAt"     timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt"     timestamp(3),
  "revokedReason" text,
  CONSTRAINT member_badges_shape CHECK (
    ("kind" = 'MILESTONE' AND "level" >= 1 AND "board" IS NULL)
    OR ("kind" = 'MONTHLY_TOP_10' AND "level" BETWEEN 200001 AND 999912 AND "board" IS NOT NULL)
    OR ("kind" IN ('FAST_FINISHER', 'TOP_RATED') AND "level" = 0 AND "board" IS NULL)
  ),
  CONSTRAINT member_badges_revoked CHECK (("revokedAt" IS NULL) = ("revokedReason" IS NULL))
);
CREATE UNIQUE INDEX member_badges_one_live
  ON public.member_badges ("profileId", "kind", "level", coalesce("board", ''))
  WHERE "revokedAt" IS NULL;
CREATE INDEX member_badges_profile ON public.member_badges ("profileId") WHERE "revokedAt" IS NULL;
ALTER TABLE public.member_badges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.member_badges FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.proplink_member_badge_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Badges are kept; a lapsed badge is revoked' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."revokedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'A badge starts live' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."profileId" <> OLD."profileId" OR NEW.kind <> OLD.kind OR NEW.level <> OLD.level
     OR NEW.board IS DISTINCT FROM OLD.board OR NEW."awardedAt" <> OLD."awardedAt" THEN
    RAISE EXCEPTION 'A badge is fixed once awarded' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."revokedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A revoked badge stays revoked; a new one is awarded instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_member_badge_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER proplink_member_badge_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.member_badges
  FOR EACH ROW EXECUTE FUNCTION public.proplink_member_badge_guard();
