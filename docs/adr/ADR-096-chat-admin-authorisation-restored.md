# ADR-096: New chats open only with Admin authorisation

**Status:** Accepted for build (Developer Brief v3.0 §9: Confirmed)
**Date:** 2026-12-14
**Reverses:** ADR-089 (and OD-46) for new chat pairs; resolves OD-53
**Plan:** `docs/BRIEF-V3-PHASE-PLAN.md`, phase V3-1
**Migration:** `20261214030000_chat_admin_authorisation`

## Context

ADR-089 opened every chat at once, with no Admin step. The brief says chat
"opens with an active subscription where required and Admin authorisation"
and marks it Confirmed, so it is built as written.

## Decision

1. **New pairs wait.** Every new Landlord ↔ Agent, Agent ↔ Investor,
   Lead ↔ Co-Investor and Buyer ↔ Agent thread starts PENDING and appears
   in the Admin queue at `/admin/chats` (bulk authorise or refuse with a
   reason; both audited). Participants are emailed when it opens.
2. **Open threads stay open.** Threads opened under ADR-089 are not
   touched.
3. **Reopening.** A closed thread asked for again reopens straight away
   only if PropLink's last decision on it was an approval; after a refusal
   or a revocation, or if it was never approved, it goes back to the Admin.
4. **Held opening message.** While a chat waits, the person who asked may
   leave one message (the Buyer's enquiry form does this). The Admin sees it
   in the queue; on approval it becomes the first message, on refusal it is
   discarded. The other person sees nothing until the chat opens; the author
   sees it in the thread. The database allows the held message only on a
   PENDING thread and only from a participant.
5. **Subscriptions** are still checked on every send, as before.
6. **Dashboard.** The Admin overview counts chats to authorise and
   Solicitor applications.

## Consequences

Conversations start more slowly; the Admin queue needs attention every
working day. If the owner later wants some pairs (for example Buyer
enquiries) to open at once, that is a one-line change per pair in
`src/services/chat/threads.ts`.

## Tests

`tests/integration/chat-db.test.ts` (waiting, authorising, held message,
refusal), `portal-db.test.ts`, `owner-decisions-db.test.ts`; browser check
on 2026-12-14 (Buyer enquiry held → Admin sees it and authorises → chat
opens with the enquiry).
