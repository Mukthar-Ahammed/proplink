# ADR-088: Lead-first funding: the Lead Investor pledges first

**Status:** Accepted (owner decision OD-47, 2026-11-27; the owner asked for
"the best possible design")
**Date:** 2026-11-27
**Amends:** ADR-045 (pledges), ADR-044 (Lead Investor)
**Business sources:** TRD (the Lead "originates or anchors" a funded
project; CI-1 one Lead plus multiple Co-Investors), Clarification Answers
Q18 (the Lead has executive authority). None of them set a pledge order;
this decision adds one.

## Context

Once Admin approved the Lead, the project opened and every KYC-approved
investor could pledge, first come first served. Co-investors could fill the
round before the Lead pledged, leaving the "anchor" investor with a token
share or none. The owner wants the Lead to commit their share first and
co-investors to fund the rest.

## Decision

1. **The Lead pledges first.** A co-investor's pledge is refused until the
   project's Lead has a live (`PLEDGED` or `BINDING`) pledge. Checked in
   `createPledge` and again by the database guard
   (`proplink_project_pledge_guard`, migration
   `20261127040000_lead_first_pledges`), inside the existing per-project row
   lock, so it is race-safe.
2. **The anchor is at least 10% of the capital**
   (`LEAD_MINIMUM_SHARE_PERCENT`, `leadMinimumPledge` in
   `src/services/projects/shares.ts`): rounded up to the penny, never below
   the project's minimum pledge, never above the capital. If less than that
   remains unfunded, the Lead takes what remains. 10% is a common anchor in
   lead-investor syndicates: enough to show the Lead has real money at risk,
   low enough not to exclude smaller Leads. The database uses the same
   number; change both together.
3. **Co-investors fund the rest** with the project's normal minimum pledge
   and the existing over-subscription protection. The Lead can pledge more
   than 10%, up to the whole capital.
4. **If the Lead cancels before signing:** co-investor pledges already made
   stay; new co-investor pledges pause until the Lead pledges again (again at
   least the anchor). The Agent and co-investors with live pledges get a
   `lead_pledge_withdrawn` email. After signing, the Lead's pledge is binding
   and only the Solicitor's recorded decisions end it (unchanged).
5. **Announcements follow the real opening.** Admin's approval no longer
   emails interested investors "open for pledges"; the Lead's pledge does
   (`announceProjectOpen`, once per Lead pledge), and the Agent gets
   `lead_committed`. The Lead's approval email tells them to pledge first.
6. **Screens:** the investor's Invest tab shows "Waiting for the Lead
   Investor" to co-investors until the Lead has pledged, "Pledge your share
   first" with the minimum to the Lead, and "Lead Investor: pledged / not
   pledged yet" beside funding progress.
7. **Existing projects:** pledges already made are untouched. The rules
   apply to new pledges only.

## Consequences

- A project cannot attract co-investor money until its Lead commits, so the
  Lead must act promptly; the funding deadline and shortfall decisions
  (ADR-051) still apply if they do not.
- Rollback: `rollback.sql` restores the previous pledge guard; revert the
  service and page changes with it.
