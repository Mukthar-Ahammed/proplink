# ADR-089: Chats open without Admin authorisation

**Status:** Accepted (owner decision OD-46, 2026-11-27)
**Date:** 2026-11-27
**Numbering note:** first written as ADR-087 / OD-44. Those numbers went to solicitor fees, so this is ADR-089 / OD-46. Migration `20261127030000_chat_without_admin_authorisation` and the log entries it wrote still say "ADR-087"; it was already applied, so it is left unchanged.
**Amends:** ADR-043 (decision 2 and 3), ADR-046 (project chats), OD-29
**Business source being changed:** Clarification Answers §D and Q10, which
asked for "an active subscription where required AND Admin authorisation".

## Context

Under ADR-043 every Landlord ↔ Agent and project chat (Agent ↔ Investor,
Lead ↔ Co-Investor) started as `PENDING` and waited in the Admin queue at
`/admin/chats`. Subscribers who had paid could not message until an Admin
approved each chat. The owner decided this step is not needed: paying for a
subscription should be enough.

## Decision

1. **Every chat opens when its business relationship creates it.** The
   Agent's proposal opens the Landlord ↔ Agent chat; an investor or the
   project's Agent or Lead opens a project chat. `ensurePrivateListingThread`
   and `ensureProjectThread` create threads as `AUTHORIZED`
   (`requiresAuthorization = false`) and log `APPROVED` in the append-only
   `chat_authorizations`, with no actor. A closed thread that reopens (for
   example when a listing returns to the pool, OD-29) reopens as `AUTHORIZED`
   and logs `REOPENED`.
2. **Subscriptions are unchanged.** Every send still needs each participant
   who must pay to have an active subscription or be in grace; a lapse makes
   the chat read-only until renewal. Buyer ↔ Agent is unchanged (OD-15).
3. **Relationship rules are unchanged.** Pairs outside the chat matrix are
   still refused by the database; a former Agent still loses access when the
   proposal is declined or withdrawn or the mandate ends (Q9); project chats
   still need the investor to be part of the project; OD-27 (pre-invite
   Agents need account authorisation) still applies.
4. **Admin keeps oversight**: revoking a chat with a reason, reported chats
   and logged reads at `/admin/chats` are unchanged. The approval queue only
   appears if an older pending thread is ever found.
5. **Existing data:** migration `20261127030000_chat_without_admin_authorisation`
   opens every thread that was still `PENDING` and logs why. It is data-only
   and additive; its rollback is a no-op (reopened chats may already hold
   messages). The database and Realtime policies still check `AUTHORIZED`,
   so no policy changed.

## Consequences

- Subscribers can message as soon as the chat exists; no Admin backlog.
- Admin no longer screens who talks to whom before the first message;
  moderation relies on reports and revocation.
- The `chat.authorised` notification is no longer sent (it was sent on
  Admin approval). Recipients still get `chat.message` emails.
- To restore the Admin step, revert the `openNow()` use in
  `src/services/chat/threads.ts`; new threads would then wait again.
