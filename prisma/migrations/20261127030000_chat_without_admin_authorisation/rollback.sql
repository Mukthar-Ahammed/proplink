-- Rollback for 20261127030000_chat_without_admin_authorisation (ADR-087).
-- Deliberately a no-op: the threads this migration opened may already hold
-- messages, so moving them back to PENDING would hide a live conversation.
-- To restore Admin authorisation, revert the service change in
-- src/services/chat/threads.ts; new threads will then wait for Admin again.
SELECT 1;
