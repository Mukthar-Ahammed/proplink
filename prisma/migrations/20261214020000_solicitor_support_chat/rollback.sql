-- Rollback for 20261214020000_solicitor_support_chat.
DROP TABLE IF EXISTS public.solicitor_support_messages;
DROP FUNCTION IF EXISTS public.proplink_solicitor_support_guard();
