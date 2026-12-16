# ADR-111: Illustrative before/after pictures on the Agent's report

- **Status:** Accepted (2026-12-16)
- **Source:** Developer Brief v3.0 §4 step 5 (AI before/after images);
  `docs/BRIEF-V3-PHASE-PLAN.md` V3-2 task 8 (optional for the Agent,
  watermarked and labelled "illustrative", through the AI service interface
  with a mock and a spend budget).

## Context

ADR-093 added the future-vision report (budget, finish date, forecast) but
left out the before/after pictures. The AI service (ADR-036) only writes
text, and the model it uses (Anthropic) does not make pictures. The project
has no image library: uploads already clean photos by byte surgery
(ADR-085). A label shown only on the page can be lost the moment someone
downloads or screenshots the picture.

## Decision

1. **Optional, on the Agent's report editor.** The Agent picks one of their
   report photos and describes the planned works in up to 200 characters
   (cleaned like other AI input; no street or postcode). The AI service
   returns an "after" picture.
2. **Through the AI service interface.** `AiProvider` gains an optional
   `illustrateRenovation(photo, type, brief)` that must return an 8-bit RGB
   or RGBA PNG. The mock draws a plain house, deterministically. The
   Anthropic provider has no such method, so in production the section says
   "not available yet" until a picture provider is chosen (OD-67). Nothing
   else changes when one is added.
3. **Watermarked in the pixels.** `src/lib/png.ts` (no dependency) reads
   the PNG, stamps faint "ILLUSTRATIVE" words across the picture and a solid
   band "ILLUSTRATIVE ONLY - AI-GENERATED" along the bottom, and writes a
   fresh PNG with no metadata. The provider's own bytes are never stored. A
   picture that cannot be read is refused.
4. **Labelled on every page.** The Landlord's and investors' report views
   show each pair side by side under "Before and after (illustrative)", with
   the sentence "Illustrative only: an AI-generated picture of how this could
   look after the works. It is not the property today and not a promise."
   and an "Illustrative" badge on the picture.
5. **Spend budget.** Each picture reserves 5,000 units from the existing
   daily AI budget (`AI_DAILY_TOKEN_BUDGET_PER_USER`,
   `AI_GLOBAL_DAILY_BUDGET`) and settles to what the provider reports
   (the mock: 3,000). Plus 10 pictures an hour per Agent and at most 6 per
   report.
6. **Stored like any upload.** The stamped picture goes through the secure
   upload pipeline (scan, private storage, signed links) as the Agent's
   file. A new table `agent_report_illustrations` links it to its photo.
   An AI picture can never be added as a property photo or used as a
   "before".
7. **Versions.** Pictures go into the next submitted version's snapshot
   (`illustrations`). Removing a photo or a picture changes the working copy
   only; a submitted version keeps its own pairs.

## Consequences

- Migration `20261221000000_report_illustrations`: one new table, additive,
  with a rollback. Applied to development on 2026-12-16.
- Investors see the pictures (they are part of the future vision), never the
  valuation (OD-40, unchanged).
- Not built: a live picture provider (OD-67), and showing the pictures on
  the public project page; they appear in the report views only.

## Verification (2026-12-16)

- Unit: `tests/unit/png-watermark.test.ts` (PNG round trip, every row
  filter, refusals, the stamp, the mock); `tests/unit/property-reports.test.ts`
  updated.
- Database: `tests/integration/report-illustrations-db.test.ts` (make,
  stamp, budget row, refusals, the 6-picture limit, a provider with no
  pictures, a broken picture, submit, the Landlord's and investors' views,
  removal, the table's check). Full suite on a throwaway Postgres: 204
  files, 2,401 tests pass.
- Browser: `tests/e2e/report-illustrations.spec.ts` passes against
  development (upload a photo, make a picture, it loads at 640 px wide,
  accessibility checks).
