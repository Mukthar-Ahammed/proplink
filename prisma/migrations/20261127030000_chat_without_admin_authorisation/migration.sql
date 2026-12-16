-- ADR-087: chats no longer need Admin authorisation. Data only, additive:
-- every thread still waiting for authorisation opens now, and the append-only
-- chat_authorizations log records why. Subscriptions are still checked on
-- every send by the service; Admin can still revoke a chat.

INSERT INTO public.chat_authorizations ("id", "threadId", "action", "actorId", "reason")
SELECT gen_random_uuid(), t.id, 'APPROVED', NULL,
       'Opened automatically: Admin authorisation removed (ADR-087)'
FROM public.chat_threads t
WHERE t.status = 'PENDING';

UPDATE public.chat_threads
SET status = 'AUTHORIZED',
    "requiresAuthorization" = false,
    "authorizedAt" = COALESCE("authorizedAt", now()),
    "updatedAt" = now()
WHERE status = 'PENDING';
