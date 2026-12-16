# ADR-097: Lead Investor competition with sealed proposals and proof of funds

- **Status:** Accepted (2026-12-14)
- **Source:** Developer Brief v3.0 §4 steps 6-7, §7, §8 (Confirmed); §7 weights (Proposed)
- **Replaces:** Agent nomination of the Lead (OD-13) for new projects

## Context

The brief has Lead Investors compete for a published project: only eligible
Leads see it first, each sends one sealed proposal with proof of funds, and
the best one wins automatically, with 24 hours to confirm. Until now the
Agent nominated a Lead, the nominee accepted and an Admin approved (OD-13).

## Decision

- **Eligible Lead:** an active Investor with approved KYC and an active (or
  in-grace) Lead Investor subscription.
- **Lead stage:** a project that is PUBLISHED, has no Lead and has never had
  a nomination. At this stage only eligible Leads see it (list and detail),
  without the Landlord's name or the street address. The publish email goes
  to eligible Leads only (`lead_round_open`).
- **Round** (`lead_competitions`): it opens when the project is published
  (or first visited), for the Admin-set window (`windows.leadHours`, 72 h).
  It is extended when the window ends with no proposals. Like the Agent round
  (ADR-092), it is brought up to date lazily on every visit and hourly by
  `/api/jobs/lead-competitions`. Every step is a guarded update, so concurrent
  callers agree.
- **Proposal** (`lead_proposals`): plan, works budget, timeline, profit share
  offered to Co-Investors and proof of funds (an uploaded, scanned document).
  The property price is fixed. One per Lead per round; editable until close.
  A new proof file must be checked again.
- **Sealed:** nobody but the author sees a proposal before close (other
  Leads, the Agent and the Landlord get a count only). The database refuses
  inserts and content changes after close, and deletes at any time.
- **Proof of funds** (Brief §8): an Admin with VERIFICATION accepts it, or
  rejects it with a reason; each view of the file is audited. A closed round
  waits until every proof is checked, so nobody is passed over because their
  proof was unchecked. Rejected proposals are excluded.
- **Ranking:** `scoreCompetition("LEAD_INVESTOR")` with the Admin weights.
  Funds and record = 60 for checked funds + 10 per project led to completion,
  up to 100. Reviews use the rating average. An exact tie goes to whoever
  proposed first. The run is stored (settings version included).
- **Offer:** the best proposal whose author is still eligible is offered the
  lead for `windows.winnerConfirmHours` (24 h), counted from no earlier than
  the close. Confirming sets the Lead, opens the project for pledges and
  grants the LEAD_INVESTOR capability, all in one transaction. Declining or
  lapsing offers the next one. When none is left, the round ends FAILED and a
  new round opens.
- **Override and appeals:** an Admin with PROJECT_OVERSIGHT may give the
  offer to another standing proposal with a reason (recorded on the scoring
  run, once). Every member sees their own score and breakdown and may appeal
  once; Admins decide appeals on `/admin/lead-competitions`.
- **Legacy:** projects with any nomination finish under OD-13. `nominateLead`
  refuses every other published project.

## Consequences

- New tables with RLS on and no client grants. Guard triggers enforce
  eligibility, sealing, the proof-check rules and the allowed status changes.
  `proplink_investor_project_guard` also accepts a Lead that comes from a
  CONFIRMED proposal.
- Automatic steps (close, score, offer, lapse) have no acting user, so they
  write structured server logs. The proposal's status, reason and time, and
  the stored run, are their record. User and Admin actions are audited.
- **Open:** the brief ranks investors with upheld complaints lower, but cases
  have no "upheld" outcome yet, so `penalised` stays false (OD-60).
