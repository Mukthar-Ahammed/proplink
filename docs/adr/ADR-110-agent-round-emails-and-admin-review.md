# ADR-110: Agent round emails and the Admin review of a round

- **Status:** Accepted (2026-12-16)
- **Source:** Developer Brief v3.0 §4 step 2, §7 ("explainable, logged, and
  open to Admin override and appeal"); completes the gaps ADR-092 left open.

## Context

ADR-092 built agent competition rounds but left three things out: an email
when a round's scores are ready, an email when the Landlord shortlists an
Agent, and an Admin screen to override a round. The data for an override
existed (ADR-091 `overrideRun`), but no screen used it for agent rounds.

In an agent round the score does not choose: the Landlord does, guided by
it (ADR-092 decision 9). So an override cannot "give the job" to anyone.

## Decision

1. **"Scores are ready" email.** When a round is scored, the Landlord gets
   the number of offers and a link to the score table, and every Agent who
   offered gets their own score and rank ("ranked 2 of 4"), never anyone
   else's. Only the request that closes the round (the guarded update)
   sends them, so a page view and the hourly job never send twice.
2. **"You are shortlisted" email** to the Agent, with a link to request a
   visit.
3. Both use two new notification events, `competition.scored` (Landlord and
   Agent) and `competition.shortlisted` (Agent). On by default and can be
   switched off on `/account/notifications`.
4. **Admin review: `/admin/agent-rounds`** (project oversight). It lists
   every live round, and those ended in the last 30 days, with the whole
   scored table: each agent's score, rank, shortlist and open state, and
   how many appeals the round has.
5. **The override changes which agent PropLink ranks first**, once per round,
   with a reason, through `overrideRun`. Only while the round is scored and
   still live, and only to an offer that still stands. The Landlord's table
   then marks that agent "PropLink's pick after review". The Landlord is
   emailed, and the choice stays theirs. The reason is kept with the run and
   in the audit log; members do not see it. The Agent's own results page
   already shows when a result was changed (ADR-108).
6. **Appeals stay in one queue.** Agents' appeals are still decided on
   `/admin/lead-competitions` (ADR-108). The new page counts them and links
   there; an upheld appeal is followed by an override here if it should
   change the ranking.

## Consequences

- No schema change and no migration.
- The Admin page reads Landlord listing data, so it is added to the
  private-listing boundary test's allow-list.
- Not built: in-app notices for these events (email only, as for the other
  listing events), and an override that removes an offer. Add one if the
  owner asks.

## Verification (2026-12-16)

- Unit: `tests/unit/agent-competition.test.ts` (emails sent once, the
  shortlist email, the Landlord's marked pick, every override refusal).
  Unit suite 146 files, 2,108 tests pass. Typecheck and lint clean.
- Database: a new case in `tests/integration/agent-competition-db.test.ts`
  runs a scored round, both emails, the Admin view, the override with and
  without the permission, a second override refused, and the audit row.
  Full suite on a throwaway Postgres: 202 files, 2,392 tests. One failure
  was the flaky `v3-retention-db` count (a parallel retention run in
  `privacy-db`); that test was fixed to check what is left, and both files
  pass alone.
- Browser: `tests/e2e/v3-pipeline.spec.ts` (now including
  `/admin/agent-rounds`) passes 5/5 on desktop against development.
