-- Rollback for 20261128010000_solicitor_firm_nominations (ADR-090).
-- Drops the firm nomination requests. Appointments they created stay in
-- project_solicitors (they are ordinary invitations/instructions).

DROP TRIGGER IF EXISTS proplink_solicitor_nomination_no_delete ON public.solicitor_nominations;
DROP TRIGGER IF EXISTS proplink_solicitor_nomination_guard ON public.solicitor_nominations;
DROP FUNCTION IF EXISTS public.proplink_solicitor_nomination_guard();
DROP TABLE IF EXISTS public.solicitor_nominations;
DROP TYPE IF EXISTS public."SolicitorNominationStatus";
