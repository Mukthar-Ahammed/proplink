# ADR-107: Web push for new messages

- **Status:** Accepted (2026-12-15). The live sender is not built (see
  `docs/BLOCKERS.md`).
- **Source:** Developer Brief v3.0 §9 ("new-message email or push with a
  link"), V3-6 task 9

## Decision

- A member turns notifications on **per browser**, on
  `/account/notifications`. The browser's subscription is stored in
  `push_subscriptions` (migration 20261220000000; server-only; at most ten
  devices a member; removed with the profile).
- When a chat message is stored, the recipient's devices get one push:
  "You have a new message." with a link to the chat. **Never** the text, the
  sender's name or any contact detail. The email rule (ADR-043) is unchanged.
- The push is best effort and never blocks the message. A subscription the
  browser has dropped is deleted.
- Sending goes through `PushProvider` (`src/services/push/provider.ts`).
  `PUSH_PROVIDER` is `mock` in development and `disabled` in production;
  production refuses the mock.
  - The mock records what it would send, and offers a throwaway key so a
    browser can subscribe locally. No notification appears.
  - The live sender (Web Push protocol with VAPID keys) needs a key pair
    from the owner and a dependency. Until then the switch is hidden in
    production.
- The service worker `public/push-sw.js` only shows the notification and
  opens a same-site path.

## Consequences

- Nothing changes for members until the live sender exists.
- Push is for chat messages only. Other events can use `pushToProfile`
  later.
