# PropLink UK — Product Context

> Living document. Update whenever product scope, constraints or phase change
> (see AGENTS.md § living-docs rule). Business source of truth (ADR-094): the
> client's Developer Brief v3.0 in `docs/business/`, then the earlier PDFs there
> where the brief is silent; v3.0 work: `BRIEF-V3-PHASE-PLAN.md`; roadmap that
> built the app: `PROPLINK_PHASE_PROMPTS.md`. The older
> `PropLink_UK_Master_Document.md` is superseded (ADR-019).
>
> **Brief v3.0 in one paragraph:** the same pipeline, refurbishment-only, with a
> scored competition at each stage: agents compete for the Landlord's property
> and the Landlord agrees the price before publishing; Lead Investors send
> sealed proposals with proof of funds; Solicitors bid on fee and reviews;
> Co-Investors make offers. Scores use published, Admin-set weights. PropLink
> takes 1% of net profit at settlement (off until legal check), and members
> book calls inside the app. Built so far: scoring and settings (ADR-091),
> agent competition (ADR-092), price agreement and future vision (ADR-093);
> see `docs/V3-RESUME.md`. The rest of this document describes the app as
> built before v3.0 and stays true until each v3.0 phase ships.

## What we are building

A web-first platform for the UK **distressed property** market. Its private
property pipeline is **Landlord → Agent → Investor (Lead / Co-Investor) → Retail
Buyer**, with project-scoped Solicitors, Admin governance and labelled advertiser
placements.

**Core business loop:** a Landlord submits a private property → Admin reviews it
before an Agent can access it → an authorised Agent manages the mandate → an
eligible Investor may register an expression of interest → a Retail Buyer may
purchase through the Agent. The app does not custody, escrow or transfer
investment funds. The in-app payments are subscriptions and (ADR-087, off
until compliance sign-off) the project Solicitor's invoiced fees, paid by the
Lead Investor by card straight to the law firm.

## Roles

| Role        | Side                                                                                         | Key actions                                                                                                                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LANDLORD`  | Supply                                                                                       | Submit the basics (postcode, street, type, quick condition, outcome, ownership document) for Admin review; the listing text is written for them; agents visit and add the detail (ADR-083); never public self-publish |
| `AGENT`     | Intermediary                                                                                 | Admin-invited; manage an authorised mandate, listings, enquiries and buyer pipeline                                                                                                                                   |
| `INVESTOR`  | Capital interest                                                                             | Complete KYC and subscription checks; Lead / Co-Investor capability is project-scoped, EOI only                                                                                                                       |
| `BUYER`     | Demand                                                                                       | Browse approved public listings, enquire, book viewings and submit offers                                                                                                                                             |
| `SOLICITOR` | Project professional (from an Admin-approved firm; one login across their projects, ADR-086) | Access only assigned projects; manage legal documentation and record external fund-status updates                                                                                                                     |
| `ADMIN`     | Governance                                                                                   | Invite Agents, review listings, moderate users/KYC and authorise sensitive project access                                                                                                                             |
| Advertiser  | Promotion                                                                                    | Admin-approved, clearly labelled sponsored placements in designated areas only                                                                                                                                        |

## Portals

One portal per role, each with its own navigation: **Landlord** (private listings,
agent proposals, mandate, project view), **Agent** (private-listing marketplace,
mandates, investor projects, retail listings, buyer pipeline), **Investor**
(projects, pledges as EOI, agreements, ledger), **Buyer** (Rightmove-style public
marketplace, saved properties, viewings, offers), **Solicitor** (one assigned
project), **Admin** (governance), plus Advertiser self-service. The live
implementation currently includes Agent, Investor, Buyer and Admin surfaces;
Landlord, Solicitor and Advertiser workflows are future work (Phases 1–6).
Server-side ownership and relationship checks are required on every private
surface. Who may do what is defined by the permission matrix in
`PROPLINK_PHASE_PROMPTS.md` §5.

**Legacy surfaces not in the business PDFs.** The original plan's Market
Intelligence and Ecosystem Marketplace portals, the landing-page metrics
(Total Distress Inventory · Completed Syndicate Deals · Accrued Success Fees ·
Vetted Referrals Routed, ADR-005) and the `SuccessFee` model come from the
superseded plan. They are not part of the current business model: do not extend
them, and decide their removal or replacement when the affected phase touches
them (ADR-019).

## The 8 distress tags

SUBSIDENCE · DAMP · RENOVATION_NEEDED · PROBATE · ASBESTOS · ROOF_REQUIRED ·
WATER_DAMAGE · FIRE_DAMAGE

## ⚠️ Compliance constraints (never violate)

1. **No investment money handling.** The app must not charge, custody, escrow,
   or transfer pooled investment funds. Expressions of interest are non-binding
   records; `SYNDICATE_PAYMENTS_ENABLED=false` is enforced at server startup.
   In-app payments are subscription fees and, from ADR-087 (flag
   `SOLICITOR_FEE_PAYMENTS_ENABLED`, off until sign-off), the Solicitor's
   invoiced fees paid by the Lead Investor straight to the firm's own Stripe
   account. Deposits and completion money are only tracked, never taken.
2. **KYC and access gates.** KYC is server-side; sensitive project documents
   require approved KYC and authorised project access. Retention and legal-hold
   behavior must follow the business/legal decisions, not be inferred from UI.
3. **GDPR.** Consent at registration (`gdprConsentAt`), cookie banner, privacy/terms
   pages, right-to-erasure endpoint, data export.
4. **RICS disclaimer** on every AI valuation/planning output.
5. **EPC rating** displayed on every listing (UK legal requirement); all material
   information (defects, probate status) disclosed.

## Deferred by design (not in Phases 0–7)

Native mobile apps · Elasticsearch · premium AVM data (Hometrack) · real capital
movement · multi-language.

## Current phase

**Brief v3.0 (2026-12-15):** Brief v3.0 phases V3-0 to V3-7 are built on `design-refresh` (uncommitted): platform settings and scoring, Solicitor membership, Agent, Lead Investor, Solicitor and Co-Investor competitions, the 1% platform fee (off), client-account view, reviews and reputation, booked calls (test provider), agreement drafting with AI help, web push (test sender), and the V3-7 hardening (ADR-091 to ADR-108). Where it stands: `docs/V3-RESUME.md`. Not launched: the legal gates in `docs/compliance/V3-LEGAL-GATES.md` have no sign-off, and the owner's checks in `docs/MANUAL_CHECKS.md` (Brief v3.0 section) are not done. Only V3-2 task 8 (AI before/after images, optional) is not built.

**Phase 2 — Landlord Listings, Admin Queue, Agent Interest and Exclusive
Mandates: in progress** on `phase-2-landlord-pipeline` (started 2026-11-18).
**Phase 1 — Roles, Access Control, Invites, Verification and Profiles:**
implemented on `phase-1-roles-access` (PR #1), started 2026-11-16. **Phase 0 closed
2026-11-18** (owner's manual authentication test passed). All 13 Phase 1 tasks
are implemented; exit waits on the browser tests and pending keys/decisions. The feature-rich marketplace and portals are
not production-ready. The roadmap is Phases 0–7 in
[`PROPLINK_PHASE_PROMPTS.md`](./PROPLINK_PHASE_PROMPTS.md); the original 12-week
sprint plan stopped at Sprint 3 and is superseded (ADR-019). See
[`PROJECT-STATUS.md`](./PROJECT-STATUS.md) and [`BLOCKERS.md`](./BLOCKERS.md).

**Mode: LOCAL-ONLY development** (2026-07-23, ADR-004) — no GitHub/Vercel/domains/
AWS/launch tasks for now; each deferred item has a revive trigger in
`HUMAN_TASKS.md` § Deferred, checked at the start of every week.

## Glossary

- **EOI** — Expression of Interest: a recorded pledge with no money movement.
- **GDV** — Gross Development Value: estimated post-refurbishment sale value.
- **Distressed property** — stock sold below market due to defects, probate, or urgency.
- **Lead / Co-Investor** — project-scoped investor capabilities; any
  co-investment process remains EOI-only until legal review and owner decisions.
- **Private listing** — landlord-supplied property data not exposed to public
  search or buyers before required Admin/Agent review.
