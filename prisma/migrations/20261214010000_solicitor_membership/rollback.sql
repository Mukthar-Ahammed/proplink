-- Rollback for 20261214010000_solicitor_membership. The SOLICITOR value of
-- SubscriptionAudience stays (enum values cannot be removed without
-- rewriting the type); nothing uses it once this is rolled back. Solicitor
-- accounts created by public application keep their profile.
DELETE FROM private.auth_signup_intents WHERE role = 'SOLICITOR';
ALTER TABLE private.auth_signup_intents DROP CONSTRAINT auth_signup_intents_self_serve_role;
ALTER TABLE private.auth_signup_intents ADD CONSTRAINT auth_signup_intents_self_serve_role
  CHECK (role IN ('LANDLORD', 'INVESTOR', 'BUYER')) NOT VALID;
DROP TABLE IF EXISTS public.solicitor_fee_schedule_items;
DROP TABLE IF EXISTS public.solicitor_fee_schedules;
DROP TABLE IF EXISTS public.solicitor_application_documents;
DROP TABLE IF EXISTS public.solicitor_applications;
DROP FUNCTION IF EXISTS public.proplink_solicitor_document_guard();
DROP FUNCTION IF EXISTS public.proplink_solicitor_decision_guard();
DROP TYPE IF EXISTS public."SolicitorFeeItemKind";
DROP TYPE IF EXISTS public."SolicitorFeeScheduleStatus";
DROP TYPE IF EXISTS public."SolicitorDocumentKind";
DROP TYPE IF EXISTS public."SolicitorApplicationStatus";
