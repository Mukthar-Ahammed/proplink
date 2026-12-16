# ADR-091: Platform settings and one scoring engine for every competition

**Status:** Accepted for build (Developer Brief v3.0 is the client's
instruction); defaults marked below still need the owner's confirmation
**Date:** 2026-12-07
**Business sources:** Developer Brief v3.0 §7 (competition and scoring
rules), §12 (weights, thresholds and call limits as Admin settings), §14
(human review of automated decisions), §15 (weights still to decide)
**Plan:** `docs/BRIEF-V3-PHASE-PLAN.md`, phase V3-0, tasks 4 to 6

## Context

The brief ranks four competitions by published scores: Agents, Lead
Investors, Solicitors and Co-Investors. It asks that weights be Admin
settings, that formulas be published, and that automatic decisions be
"explainable, logged, and open to Admin override and appeal". None of this
existed. Each competition is built in a later phase; all four need the same
foundation.

## Decision

1. **One pure scoring engine** (`src/services/scoring/engine.ts`). It takes
   a competition kind, weights and entries and returns a rank, a score out
   of 100 and a per-factor breakdown. It is deterministic and uses integer
   arithmetic, so a stored run can be recomputed and gives the same answer.
   No AI takes part in ranking.
2. **Four factor rules.** Higher is better (share of the best value); lower
   is better (best value divided by this one); a fixed scale (stars out of
   5); and closeness to the median.
3. **Agent valuations score by closeness to the median**, not "higher is
   better". Rewarding the highest valuation would pay agents to overvalue,
   which the brief's own example (asking £200,000, valued £160,000) warns
   against. **This rule is the developer's proposal**: the brief gives
   valuation a weight of 25 but does not say how to mark it.
4. **No reviews yet scores half marks** on the reviews factor, so new
   members can still win. Developer's proposal.
5. **An upheld complaint ranks an entry behind every clean entry** (brief
   §7), whatever its score.
6. **Ties** are broken by a caller-supplied number, lowest first (for
   solicitors: the time last appointed, which gives the brief's rotation),
   then by entry id so the result never depends on input order.
7. **Settings are versioned and append-only**
   (`platform_settings_versions`). Each save adds a version; no row means
   the built-in defaults (version 0). A competition records the version it
   opened with and is scored with it, so a weight change never moves a
   running competition.
8. **Every run is stored** (`scoring_runs`): inputs, weights, settings
   version and ranked result. A database trigger makes the run immutable
   apart from one Admin override, and stops deletion.
9. **Override and appeal.** An Admin with project oversight may replace the
   winner once, with a reason; the original stays on record. A member may
   appeal their own result once per run; an Admin decides. Upholding an
   appeal does not change the winner by itself; that is a separate override.
10. **A member sees only their own result**: rank, breakdown, number of
    entries and weights. Never another member's figures.
11. **Weights are published** at `/how-scoring-works`, read from the
    settings in force.
12. **Permissions.** Settings need `SYSTEM_INTEGRATIONS`, as every page
    under `/admin/settings` does. Overrides and appeal decisions need
    `PROJECT_OVERSIGHT`.

## Defaults

From the brief: Agents (reviews 30, fee 30, valuation 25, timeline 15), Lead
Investors (return 35, timeline 25, funds and record 25, reviews 15), agent
window 48 hours, winner confirms within 24 hours, valuation gap 10%,
milestones 1, 5, 10, 25.

Placeholders, because the brief says "to be set": Solicitors (fee 60,
reviews 40), Co-Investors (amount 40, share asked 30, reviews 20, proof of
funds 10), the other competition windows, 4 booked calls a month for every
paying role, Top Rated at 4.5 stars over 5 reviews.

## Consequences

- The four competitions (V3-2 to V3-5) call `runCompetition` and store the
  settings version when they open. Nothing calls it yet.
- Settings changes are not maker-checker (two Admins), which the plan
  suggested. The existing two-person flow covers permission grants only;
  extending it is left until the owner asks for it.
- No Admin screens yet for overrides and appeals; they arrive with the
  first competition (V3-2).
- The Admin page is at `/admin/settings/platform`. It is not yet linked
  from the Admin sidebar.
- Migration `20261207000000_platform_settings_and_scoring` is additive, has
  a rollback, and is **not applied to any database yet**.

## Verification

`tests/unit/scoring-engine.test.ts` and `tests/unit/scoring-runs.test.ts`
(37 tests). Full unit suite: 137 files, 1,956 tests pass. Typecheck, lint
and format pass on the new files. The database triggers are not yet
exercised by a database test.
