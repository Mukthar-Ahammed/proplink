# ADR-093: The Landlord agrees the price before publishing; valuation-gap alert; future-vision report

**Status:** Accepted for build (Developer Brief v3.0 is the client's
instruction)
**Date:** 2026-12-14
**Amends:** ADR-044 (investor projects: the purchase price), ADR-085 (agent
property report), OD-40 (agent valuation private to the Landlord)
**Business sources:** Developer Brief v3.0 §4 steps 3, 4 and 5
**Plan:** `docs/BRIEF-V3-PHASE-PLAN.md`, phase V3-2, tasks 5 to 7
**Migration:** `20261214000000_price_agreement_and_future_vision`

## Context

Until now an Agent could publish a mandated property to investors with any
purchase price they typed, and the Landlord never confirmed it. The brief
asks that the Landlord explicitly agree the price before publishing, that
PropLink flag a valuation far from what the Landlord hoped for (and offer an
independent RICS valuation), and that the report investors see include a
"future vision": an itemised budget, a target finish date and a forecast sale
value backed by comparable sales, labelled as estimates.

## Decision

1. **Asking price.** The Landlord may enter an asking price on the listing's
   new Price tab (`landlord_listings.askingPriceGBP`, optional). It is seen
   only by the Landlord, the Admin and the Agent holding the ACTIVE mandate;
   competing Agents never see it, so their valuations stay independent. It
   is fixed once a price is agreed.
2. **Valuation-gap alert.** Gap = |asking − valuation today| ÷ asking, in
   basis points, rounded. An alert (`valuation_gap_alerts`) is raised when the
   gap is **strictly more than** the platform setting
   `valuationGapBasisPoints` (default 1000 = 10%), matching the brief's "more
   than". It is checked when a report version is submitted and when the
   asking price changes; once per (report version, asking price). The Admin
   sees an open queue at `/admin/valuation-gaps` (listing moderation
   permission) and marks alerts reviewed with an optional note.
3. **RICS offer.** The Landlord answers "yes" or "no thanks" once; the answer
   is recorded only. Nothing is paid in the app; PropLink arranges the
   surveyor outside it (who pays is OD-49).
4. **Who sets the price.** The mandated Agent proposes a price in their report
   (`proposedPriceGBP`), backed by at least one comparable sale for the
   valuation. The Landlord agrees it with one button that names the amount;
   the server checks the report version and price the page showed, so a
   report updated in between is never agreed unseen. Disagreement is handled
   in messages and an updated report.
5. **Agreement record.** `listing_price_agreements` stores the mandate, the
   report and version, the price, the asking price and valuation at the time,
   who agreed and when. Append-only (trigger), once per (mandate, report
   version). The Agent is notified (`price.agreed`).
6. **Publishing gate.** `publishingPrice(mandateId)` requires an ACTIVE
   mandate, the Agent's latest submitted report proposing a price, an
   agreement for that mandate at the same price (a later version with the
   same price keeps it valid; a different price needs a new agreement), and a
   complete future vision. It applies to the Agent's and the Admin's publish
   pages. The agreed price becomes the project's purchase price: the server
   overrides whatever the form sends, and editing terms never changes it.
7. **Future vision.** The report gains an itemised budget
   (`agent_report_budget_items`, up to 12 lines; the works range becomes
   their sum), a target finish date, a forecast sale value and forecast
   comparables (`agent_report_comparables`, purpose FORECAST, up to 5). The
   snapshot stores them, so every submitted version is fixed and dated. The
   fixed label "Forecasts are estimates, not promises." is shown wherever it
   appears.
8. **Who sees what.** Valuation comparables and the proposed price are private
   to the Landlord, like the valuation (OD-40). The future vision (budget,
   finish date, forecast and its comparables) is shown to investors.

## Consequences

- Projects published before this change keep their purchase price; only new
  publishing goes through the gate.
- Test fixtures (`mandateChain`) now insert an agreed price by default.
- The plan's exit-gate wording "fires at the threshold" is corrected to
  "fires above the threshold, not at it".
- AI before/after images (task 8) are not part of this decision; built later in ADR-111.

## Tests

`tests/unit/price-agreement.test.ts`, `tests/unit/property-reports.test.ts`,
`tests/integration/price-agreement-db.test.ts`; browser check on 2026-12-14
(asking price → report → gap alert → RICS answer → agree → Admin queue →
publish at the agreed price → investor future vision).
