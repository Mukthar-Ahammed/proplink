# ADR-094: Developer Brief v3.0 is the business source of truth

**Status:** Accepted (the client issued the brief; the owner confirmed on
2026-12-14)
**Date:** 2026-12-14
**Amends:** ADR-019 (which documents are current), `AGENTS.md` source order
**Business sources:** `docs/business/PropLink_UK_Developer_Brief_v3.0.pdf`
**Plan:** `docs/BRIEF-V3-PHASE-PLAN.md`, phase V3-0, tasks 1 and 2

## Context

The app was built to the Technical Requirements Document v1.0 and the
Clarification Answers v1.2, through the Phase 0–7 roadmap in
`docs/PROPLINK_PHASE_PROMPTS.md`. The client has since issued Developer Brief
v3.0. It keeps the pipeline but adds competitions at each stage (agents, Lead
Investors, Solicitors, Co-Investors), a published scoring method, the
Landlord's price agreement, a 1% platform fee and booked calls, and it
reverses nine recorded decisions.

## Decision

1. The source-of-truth order is now: (1) Developer Brief v3.0; (2) the TRD,
   Clarification Questions and Clarification Answers, where the brief is
   silent; (3) `docs/BRIEF-V3-PHASE-PLAN.md` for the v3.0 work and
   `docs/PROPLINK_PHASE_PROMPTS.md` for what was built before it; (4)
   everything else.
2. The brief PDF lives with the other client documents in `docs/business/`.
3. Traceability from brief sections to work is the source tag on each task in
   `docs/BRIEF-V3-PHASE-PLAN.md` (`[Brief §N]`, `[Brief §N; proposal: …]`,
   `[Proposal]`, `[Deviation: …]`). Appendix C of the phase prompts keeps
   tracing the earlier documents.
4. Where the brief reverses a recorded decision, the change is not silent:
   each of the nine is an open decision (OD-51 to OD-59) with the default
   used until the owner answers, and is built only in the phase that needs
   it. Where the brief is silent, the plan's proposals are safe defaults the
   client can change. The plan's four deviations need the owner's agreement
   before they are built.
5. What is already built keeps working until the v3.0 phase that replaces it
   ships; existing projects and records are not migrated retroactively unless
   a later ADR says so.

## Consequences

- New sessions read the brief and the v3.0 plan before the Phase 0–7 prompts.
- Earlier ADRs stay valid until a v3.0 ADR amends them; ADR-091 to ADR-093
  already do so for scoring, agent competition and price agreement.
- The Flipper (investor buys) flows stay behind `FLIPPER_FLOWS_ENABLED=false`;
  retiring them (V3-0 task 3) waits for the owner (OD-59).
