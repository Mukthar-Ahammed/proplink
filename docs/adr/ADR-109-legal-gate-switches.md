# ADR-109: Production-off switches for the legally gated v3.0 features

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §14; `docs/BRIEF-V3-PHASE-PLAN.md` V3-7 legal table ("feature kept off until signed off")
- **Resolves:** OD-66 (the owner asked the developer to decide)

## Context

ADR-108 found four legal items whose features were live in the code with no
switch: co-investor offers (FCA), worldwide co-investor registration, one
competing Solicitor acting for all parties, and automatic Lead and
Co-Investor winners with no Admin step. None has a written sign-off. A
production deployment made by mistake would have opened all four.

## Decision

Three switches in `src/env.ts`. Left unset, each is **on in development,
tests and the hosted demo, and off in production**. Production turns one on
by setting it to `true`, after the sign-off is recorded in
`docs/compliance/V3-LEGAL-GATES.md`.

| Switch                          | Legal items it holds back                                                 | What is refused while off                                     |
| ------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `LEAD_COMPETITION_ENABLED`      | Automatic winners (Lead)                                                  | Sending a Lead proposal                                       |
| `SOLICITOR_COMPETITION_ENABLED` | One Solicitor for all parties                                             | Sending a Solicitor bid; an Admin appointing a round's winner |
| `CO_INVESTOR_OFFERS_ENABLED`    | FCA co-investment; overseas co-investors; automatic winners (Co-Investor) | Sending a Co-Investor offer                                   |

The member sees: "This is not available yet. PropLink will open it once its
legal checks are complete."

## Why this shape

- The guard is at the point of entry. With no proposals, bids or offers,
  no automatic decision can be made, so the scoring and jobs need no change.
- Defaulting to on outside production keeps every existing test and the
  demo working; defaulting to off in production means a missing setting
  fails safe.
- Overseas co-investors have no switch of their own because the app holds
  no country of residence. They ride on the co-investor switch until a
  country field exists.
- An Admin confirmation step before a Lead or Co-Investor winner takes
  effect was not built. If the lawyer requires one, it is a separate change.

## Consequences

- In production the v3.0 pipeline stops after the Agent stage until the
  switches are turned on. Direct appointment of a Solicitor by an Admin
  (ADR-086) is unchanged.
- The forms still show while a switch is off; the refusal appears on
  sending. Hiding them is a later polish.
- Tests: `tests/unit/legal-gates.test.ts`.
