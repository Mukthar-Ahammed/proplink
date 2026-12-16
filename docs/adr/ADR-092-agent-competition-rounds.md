# ADR-092: Agents compete in a timed, scored round; the Landlord shortlists three

**Status:** Accepted for build (Developer Brief v3.0 is the client's
instruction)
**Date:** 2026-12-07
**Amends:** ADR-038 (agent proposals), ADR-039 (mandates), ADR-084 (site
visits; replaces the OD-39 "visit before proposing" rule for new rounds)
**Business sources:** Developer Brief v3.0 §4 step 2, §7
**Plan:** `docs/BRIEF-V3-PHASE-PLAN.md`, phase V3-2, tasks 1 to 4 and 9

## Context

Until now an Agent had to visit a property before proposing (OD-39), at
most five Agents could hold an open visit, and the Landlord compared
proposals with no score and no deadline. The brief changes the order:
Agents offer first inside a 24-48 hour window, each offer gets a combined
score out of 100, the Landlord shortlists up to three Agents for a free
valuation visit and then chooses one.

## Decision

1. **A round per listing** (`agent_competitions`). It opens when the
   listing is in the agent pool with no live round, for the Admin window
   (`windows.agentHours`, default 48), and keeps the settings version it
   opened with. One live round per listing, by a partial unique index.
2. **Rounds move forward on read**, in `currentRound`: every proposal,
   visit, choose and page-view path calls it, and an hourly job
   (`/api/jobs/agent-competitions`) covers listings nobody opens. Each
   step is a guarded update, so concurrent requests agree.
3. **While open:** a verified Agent sends fee, valuation and a new
   **timeline to sale in weeks**, with no visit first, and may edit until
   the deadline. Agents see how many have offered, never who or what.
4. **At the deadline:** with at least one offer the round is scored by the
   ADR-091 engine and stored; with none, it stays open for another full
   window. No offers are accepted after a round is scored.
5. **Fees are compared on one base.** A percentage fee is priced on the
   median valuation of the round, so a low valuation cannot make a fee look
   cheaper. A fixed fee is used as it is. An Admin minimum percentage fee
   (`agentMinFeeBasisPoints`, default none) is checked when offering.
6. **The Landlord sees scores throughout**: provisional while offers are
   open, final once closed, with the per-factor breakdown.
7. **Shortlist of at most three** (`agent_shortlist_entries`), once the
   round is scored. Enforced by a database trigger under the round's row
   lock. Entries are not removed.
8. **Only shortlisted Agents may request a visit.** The address still
   reaches an Agent only when the Landlord accepts their visit (OD-36).
9. **The Landlord chooses**, guided by the score, once offers close: from
   the shortlist if there is one, otherwise any open offer. The score never
   chooses for them (brief §15 leaves "fully automatic" open).
10. **A round ends** when its mandate is accepted, or when every offer in
    it has been withdrawn or declined. If the listing returns to the pool a
    new round opens, and an Agent declined in an earlier round may offer
    again.
11. **Legacy rounds.** Listings that already had proposals or visits when
    the migration runs get a `LEGACY` round and finish under the earlier
    visit-first rules.

12. **Renewal is kept (OD-28).** When a mandate ends, the Landlord may
    re-choose the agent who held the most recent mandate straight away,
    without waiting for the new round to close.

## Consequences

- OD-39's limit of five open visits per listing still exists but can no
  longer be reached in a new round, since at most three Agents may visit.
- The mandate still copies the contract period from the proposal; the
  timeline is used for scoring only.
- Built later in ADR-110: the two emails and the Admin review screen.
  The Agent's appeal screen is `/account/results` (ADR-108).
- Not built here: emails for "scores are ready" and "you are shortlisted"
  (both sides see it on their pages), an Agent's own appeal screen, and the
  Admin override screen for a round. The data and services for override
  and appeal exist (ADR-091).
- Still to build in V3-2: the valuation-gap alert, the Landlord's price
  agreement before publishing, the extra future-vision report fields and
  AI before/after images.
- Migration `20261207010000_agent_competitions` is additive, has a
  rollback, and is **not applied to any database yet**.

## Verification

Checked on 2026-12-07 against the disposable local Postgres (all migrations
applied from empty, including `20261207000000` and `20261207010000`):

- Full suite: 181 files, 2,194 tests pass (unit and real-database).
- `tests/integration/agent-competition-db.test.ts` runs the whole round
  through the real services and checks the database rules: one live round
  per listing, at most three shortlist entries, never removed, scoring runs
  and settings history unchangeable, one Admin override.
- `tests/unit/agent-competition.test.ts` (25 tests) and five new tests in
  `tests/unit/agent-marketplace.test.ts`.
- Older tests of the visit-first flow mark their listings as `LEGACY`
  rounds (`tests/helpers/agent-competition-fixtures.ts`).
- `/how-scoring-works` opened in Chromium at desktop and phone width: 200,
  four tables, no console errors, no sideways scroll.

Not checked: the signed-in Agent and Landlord screens in a browser. The
development Supabase project did not resolve on that day, so nobody could
sign in locally. The migrations are not applied to development, staging or
production.
