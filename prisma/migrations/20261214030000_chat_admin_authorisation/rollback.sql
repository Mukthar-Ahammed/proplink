-- Rollback for 20261214030000_chat_admin_authorisation. Held opening messages
-- are lost; the threads themselves are unchanged.
ALTER TABLE public.chat_threads DROP CONSTRAINT IF EXISTS chat_threads_opening_message;
ALTER TABLE public.chat_threads DROP COLUMN IF EXISTS "openingFrom";
ALTER TABLE public.chat_threads DROP COLUMN IF EXISTS "openingMessage";
