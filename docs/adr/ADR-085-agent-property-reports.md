# ADR-085: Agent property reports, and photo metadata stripping

**Status:** Accepted (client change request, Phase C; owner decision OD-40, 2026-11-26)
**Date:** 2026-11-26

## Context

The client wants the Agent, not the Landlord, to provide the detailed
property data after visiting (ADR-083, ADR-084).

Before this change, investors saw the Landlord's own description and photos,
filtered by the mandate disclosure (ADR-040). Under the short form (ADR-083)
those are only a few ticks, a generated paragraph and often no photos.

The owner decided:

- Investors and buyers see agent-verified details.
- Every price stays the Agent's.
- The Agent's valuation is private to the Landlord and Admins (OD-40).
- AI may draft the Agent's description, but only when the Agent asks.

## Decision

### Data (migration `20261126020000_agent_property_reports`, additive, with rollback)

- **`agent_property_reports`** (one per Agent per listing) is the Agent's
  working copy. It holds:
  - title and description;
  - facts: bedrooms, bathrooms, receptions, floor and plot area, tenure and
    lease years, EPC, council tax band, approximate build year, parking,
    garden;
  - a works estimate range and notes;
  - a private valuation (value now and after works);
  - a `version` number and `submittedAt`.

  Money is integer pence. Check constraints cover ranges, an ordered works
  range, leasehold-only lease years, council tax band A–I, and
  `version = 0` exactly when the report has never been submitted.

- **`agent_report_conditions`:** one rating (GOOD / FAIR / POOR / URGENT) and
  a short note for each of 9 areas.
- **`agent_report_files`:** photos, floor plans, EPC certificate and other
  documents, with a label, an order and one cover photo (enforced by a
  partial unique index).
- **`agent_property_report_versions`:** an append-only JSON snapshot of each
  submission. A trigger forbids changing or deleting a version.
- **Guards:**
  - Only Agents write reports, and only with a COMPLETED visit to the
    listing or an offered or active mandate on it.
  - The listing and Agent never change, and the version only goes up.
  - Files must be the Agent's own clean uploads, and photos must be verified
    images.
- **Privacy:** all four tables are server-only.

### Service (`src/services/landlord/propertyReports.ts`)

- **Agent actions:**
  - Save the working copy (nobody else sees it).
  - Attach files: up to 40 photos and 10 other files. The first photo
    becomes the cover. Files can be relabelled, reordered, made the cover or
    removed.
  - "Write the description for me": the AI assistant from ADR-036 with
    feature `report_assistant` (same rate limit and budget). It receives the
    facts and ratings but never the address or the valuation. If AI is
    unavailable, a fixed template is used.
  - Submit: checks the report is complete, takes an optimistic version bump,
    writes the snapshot, audits it (`AGENT_REPORT_SUBMITTED` or `_UPDATED`)
    and emails the Landlord (`report.submitted`).
- **Completeness rules:**
  - Every report: title, a description of at least 80 characters, tenure
    and a works estimate.
  - Property: bedrooms, bathrooms and floor area; all 9 areas rated; at
    least 3 photos.
  - Land: plot area; outside and grounds rated; at least 1 photo.
- **Text cleaning:** free text loses contact details, links and markup. Any
  report text that names the listing's street or full postcode is refused,
  because whether investors see the address is the Landlord's disclosure
  choice.
- **Readers:**
  - `listReportsForOwner`: the Landlord's own listing only. Each Agent's
    latest version, with the valuation.
  - `investorReportView`: the mandated Agent's latest version. The valuation
    is removed; documents only for KYC-approved investors (Q17). Links are
    signed for that viewer.
  - `reportPrefill`: the Agent's own text, used to pre-fill the
    publish-to-investors and list-for-sale forms. Money terms are always
    typed by the Agent.

### Display

- **Agent:** a new editor page `/agent/reports/[listingId]`, linked from the
  Site visit tab once the visit is done and from the mandate page (the
  marketplace page is hidden once an Agent holds the mandate).
- **Landlord:** a new "Agent reports" tab on the listing page.
- **Investors:** the project's Property tab leads with the Agent's report
  (photos, facts, condition, works estimate, "Verified by [agency]" and the
  visit date). Location still follows the Landlord's disclosure. The
  Landlord's original description is a collapsed "Owner's original
  description". Without a report, the earlier view stays.
- **Buyers:** unchanged in shape. The list-for-sale form is pre-filled from
  the report.
- `PropertyReportView` is the shared component for these views.

### Photo metadata (`src/services/uploads/stripMetadata.ts`)

Every previewable image now loses its embedded metadata before it is
stored. This works directly on the file bytes and has no new dependency.

- **JPEG:** APP1 (EXIF/XMP), APP13 (IPTC) and comments are dropped. A
  minimal EXIF block keeps only the orientation, so phone photos stay the
  right way up.
- **PNG:** eXIf and text/time chunks are dropped.
- **WebP:** EXIF and XMP chunks are dropped and their flags cleared.

A malformed image is refused rather than stored with metadata still inside.
This closes the GPS-location leak flagged in ADR-083 for every role's
uploads.

### Privacy

The GDPR export includes the Agent's reports. Reports are business records
attached to the listing, and erasure of an Agent is already blocked while
they hold a mandate.

## Consequences

- Investors see verified, structured data. The Landlord compares what each
  Agent found alongside their price.
- Submitted versions are permanent, so what an investor was shown can
  always be reconstructed.
- Existing uploads made before this change keep any metadata they had. New
  uploads are clean. Re-processing old files is a separate, optional job.
