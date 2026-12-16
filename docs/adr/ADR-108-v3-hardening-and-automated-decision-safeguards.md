# ADR-108: v3.0 hardening, automated-decision safeguards and legal gates

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §7 (explainable, override, appeal), §14 (legal checks); `docs/BRIEF-V3-PHASE-PLAN.md` V3-7 (Proposal)
- **Open decisions:** OD-64 (retention periods), OD-65 (terms wording), OD-66 (legal gates with no switch)

## Context

V3-7 closes the v3.0 build: permission and database checks for everything
V3-0 to V3-6 added, a browser journey, rollback rehearsal, retention rules,
safeguards for automatic decisions, and the terms and privacy text.

An audit of the four competitions found the explanation and the Admin
controls in place, but only Lead Investors could appeal a result:

| Competition   | Who makes the final choice                                  | Explanation shown    | Admin control                           | Appeal before V3-7 |
| ------------- | ----------------------------------------------------------- | -------------------- | --------------------------------------- | ------------------ |
| Agents        | The Landlord, from an automatic shortlist of up to three    | Yes (Agent's banner) | Admin reviews listings and complaints   | No                 |
| Lead Investor | Automatic, after an Admin has checked every proof of funds  | Yes                  | Change the winner, with a reason        | Yes                |
| Solicitor     | Automatic ranking; an Admin appoints the winner             | Yes                  | Appoint, exclude or change the winner   | No                 |
| Co-Investor   | Automatic, top-down by rank; Admin checks proof where given | No                   | Exclude an offer; the next one moves up | No                 |

## Decision

1. **One results page for everyone: `/account/results`.**
   `myScoredResults` (`src/services/scoring/myResults.ts`) finds every stored
   scoring run the member took part in, in any competition, and shows their
   own rank, total, the weight, score and points for each factor with the
   plain-English rule, whether they were chosen, and whether an Admin changed
   the winner. Nobody else's figures are shown.
2. **One appeal route for every competition.** The page's "Ask for a review"
   form calls the existing `fileAppeal`, which checks the member took part
   and allows one appeal per result. Admins decide every appeal in the
   existing queue on `/admin/lead-competitions`; appeals from other
   competitions are labelled by competition. The Lead panel's own appeal
   button stays.
3. **Admin override stays per competition**, as in the table. There is no
   single "pick any Co-Investor offer" override: an Admin excludes an offer
   with a reason and the next in rank takes the place. A positive override
   can be added if the lawyer asks for one (OD-66).
4. **Privacy notice and terms.** The draft privacy page gains "Automatic
   decisions" and "Calls and drafting help"; the draft terms page gains plain
   summaries of staying on the platform, the platform fee (off) and
   automatic ranking. They describe what the app does; the binding clauses
   come from the lawyer (OD-65).
5. **Retention** (`docs/compliance/RETENTION.md`, OD-64). The daily job now
   deletes web-push devices not used for 180 days. It counts for review, and
   never deletes: proof-of-funds documents of people who were not chosen (90
   days after the decision), discarded agreement drafts (90 days) and call
   records older than a year. Proposals, bids, offers and scoring runs stay
   with the project for six years.
6. **Legal gates** are recorded in `docs/compliance/V3-LEGAL-GATES.md`. Three
   of the eight have a switch that is off or a feature that is not built.
   The other five are live in the code with no switch; nothing has a written
   sign-off. Whether to add switches or wait for sign-off before launch is
   the owner's call (OD-66).

## Checks added

- `tests/integration/v3-permissions-db.test.ts`: 29 v3.0 actions, each called
  as all six roles on the real database; every v3.0 table is server-only (RLS
  on, no client grant, no policy); no client role can run a guard function.
- `tests/integration/v3-retention-db.test.ts`.
- `tests/e2e/v3-pipeline.spec.ts`, on desktop and phone with axe: result,
  appeal, Admin decision, the member sees the answer; the v3.0 Admin, member
  and public pages.
- `scripts/rehearse-rollbacks.mjs --from 20261207000000`: all 18 v3.0
  migrations rolled back and re-applied with an identical schema.

## Consequences

- A member can appeal an Agent, Solicitor or Co-Investor ranking that was
  decided before this change; the page reads stored runs.
- The appeal queue lives on the Lead competitions page. If volume grows it
  should move to its own Admin page.
- The browser check found red page-header badges below 4.5:1 contrast; they
  now use a white background like the warning badge.
