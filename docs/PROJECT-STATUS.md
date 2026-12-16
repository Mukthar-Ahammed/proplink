# PropLink UK — Project Status

**Status snapshot:** 2026-11-18

**Repository branches:** `phase-0-stabilise` (pushed; Phase 0 open on one owner
step) and `phase-1-roles-access` (Phase 1 in progress, ADR-020).

**Last Phase 0 implementation commit:** `67ad6c5` (2026-11-16).

## 2026-12-15 Brief v3.0, phases V3-0 to V3-7 (ADR-091 to ADR-108)

- Brief v3.0 phases V3-0 to V3-7 are built and committed on `design-refresh` (pull request #4 on the fork): platform settings and scoring, Solicitor membership, Agent, Lead Investor, Solicitor and Co-Investor competitions, the 1% platform fee (off), client-account view, reviews and reputation, booked calls (test provider), agreement drafting with AI help, web push (test sender), and the V3-7 hardening (ADR-091 to ADR-108). Where it stands: `docs/V3-RESUME.md`. Not launched: the legal gates in `docs/compliance/V3-LEGAL-GATES.md` have no sign-off, and the owner's checks in `docs/MANUAL_CHECKS.md` (Brief v3.0 section) are not done.
- **V3-7 (ADR-108):** permission matrix for 29 v3.0 actions across all six
  roles and a server-only check for every v3.0 table; rollback and re-apply
  of all 18 v3.0 migrations with an identical schema; retention rules for
  proposals, proof-of-funds documents, call records and drafts; one "Your
  results" page with an appeal for every competition; privacy and terms
  drafts updated; browser journey on desktop and phone with axe.
- **Database:** 95 migrations, applied to development only. Not applied to
  staging or production.
- **Open:** OD-51 to OD-67; owner tasks H9.1 to H9.5 in `HUMAN_TASKS.md`.
- **2026-12-16 (ADR-110):** the agent round's "scores are ready" and "you
  are shortlisted" emails, and `/admin/agent-rounds` to review a round's
  top-ranked agent with a reason.
- **2026-12-16 (ADR-111):** V3-2 task 8, optional before/after pictures on
  the Agent's report, watermarked "illustrative" in the pixels, from the
  daily AI budget; mock provider only until a picture provider is chosen
  (OD-67). Migration `20261221000000_report_illustrations` applied to
  development.
- **2026-12-16 (night):** phone-width sweep at 375px
  (`tests/e2e/phone-sweep.spec.ts`) fixed the top bar overflowing on
  Landlord and investor pages, tab bars widening detail pages by up to
  344px, unlinked form labels and keyboard-unreachable scrolling tables;
  the Landlord's before/after panel checked in a browser. All 19 v3.0
  migrations rolled back and re-applied on Docker with an identical schema.
- **Not built:** a live picture provider (OD-67); live call provider;
  live web-push sender; lawyer's wording for templates and terms.

## 2026-11-26 client change 1, Phase A (ADR-083, branch `design-refresh`)

- Landlords give only the basics; the server fills the area from the
  postcode (postcodes.io, mock in tests) and writes the listing text (AI or
  a fixed template). The ownership document stays required; photos optional.
- Agents see the street and full postcode only once the Landlord accepts
  them (OD-36); agents with proposals already open keep it (OD-37).
- Migration `20261126000000_landlord_quick_listing` (additive, with
  rollback) is written but not applied anywhere yet. Unit tests pass; the
  database tests need a migrated test database.
- **Phase B built (ADR-084):** site visits with address on acceptance,
  dispute handling and visit rules; migration
  `20261126010000_site_visits` written, not applied. - **Phase C built (ADR-085):** Agent property reports lead what investors
  and buyers see (valuation private, OD-40); image uploads now lose GPS and
  other metadata. Migration `20261126020000_agent_property_reports`
  written, not applied.
- **Solicitor panel, Phase S1 built (ADR-086, OD-41):** Solicitors are
  appointed only from Admin-checked, approved firms. Migration
  `20261127000000_solicitor_firms` written, not applied. S2 built too: one
  login per person across projects, instructions accepted in the app,
  per-project access and RLS (migration
  `20261127010000_solicitor_multi_project`, not applied). S3 built too: the
  Lead Investor chooses the firm, the Agent may raise a conflict, the
  Solicitor confirms no conflict and may quote a fee (migration
  `20261127020000_solicitor_selection`, not applied).
- **The firm names its Solicitor (ADR-090, OD-48, 2026-11-28):** the Admin
  appoints the firm; the firm's contact email gets a link to name the fee
  earner, who then gets the normal invitation. Migration
  `20261128010000_solicitor_firm_nominations` applied to the dev database.
- **Solicitor fees (ADR-087, OD-44, 2026-11-28):** the Lead Investor pays
  the Solicitor's invoiced fees (engagement fee, searches and disbursements,
  abortive fees) by card, straight to the firm's own Stripe Connect account,
  within Admin limits; deposits and completion money are only tracked, with
  the bank-details fraud warning. Migration `20261128000000_solicitor_fees`
  applied to the dev database. Card payments are off
  (`SOLICITOR_FEE_PAYMENTS_ENABLED=false`) until H8.1 and H8.2.

## 2026-11-19 hosted client demo (ADR-076, branch `design-refresh`)

- Netlify demo prepared: `PROPLINK_ENV=demo` (production build, mock
  providers, staging database), `netlify.toml`, `config/netlify-demo.env`,
  demo banner, noindex, Admin-only `/dev/mail`, database-backed demo mail and
  upload stores (migration `20261122000000_demo_hosted_stores`, not yet
  applied to staging). Unit tests pass; a local demo-mode production build
  starts and passes the banner, robots, header and mail-gate checks.
- Owner steps: `docs/runbooks/NETLIFY-DEMO.md` (H7.7). Not deployed.

## 2026-11-18 update

- **Phase 1** pushed; PR #1 (Phase 0 + Phase 1 into `main`) open. Three
  credential-dependent checks carried forward; exit waits on the owner's hand
  check of three Admin flows.
- **Phase 2 build complete** on `phase-2-landlord-pipeline` (see
  `docs/phases/PHASE-2-REPORT.md`). All eight tasks done: Landlord module
  (ADR-034), AI listing assistant (ADR-036; mock until `ANTHROPIC_API_KEY`
  exists), Admin review queue (ADR-037), private-listing hardening and
  leakage crawl, Agent marketplace and proposals (ADR-038), exclusive mandate
  (ADR-039), Landlord data exposure (ADR-040), chain notifications (ADR-041).
  Exit waits on the owner checks listed at the end of the Phase 2 report.
  PR #1's CI is green.
- **Phase 3 build complete** on `phase-3-subscriptions-chat`: Stripe
  subscriptions (ADR-042), one-to-one chat (Admin authorisation removed by ADR-089) with private
  Realtime, attachments, notifications, Buyer ↔ Agent migration and Admin
  tools (ADR-043).
- **Phase 4 build complete** on `phase-4-investor-projects`: investor projects
  and one Lead per project (ADR-044), race-safe pledges (ADR-045), portal,
  project chats and Landlord view (ADR-046), Solicitor accounts with RLS
  scope (ADR-047), agreements and e-signature (ADR-048), funds status, costs
  and changes (ADR-049), sale and append-only ledger (ADR-050), project
  decisions (ADR-051). Every exit-gate item is proven by tests; owner checks
  and the Dropbox Sign live smoke test are pending.
- **Phase 7 started** (2026-11-19) on `phase-7-hardening`: hardening, compliance,
  performance and release readiness (`docs/phases/PHASE-7-REPORT.md`). Production
  rollout stays deferred. Tasks 1-4 done locally: security review, client roles
  deny-by-default (ADR-063), rate-limit outage behaviour (ADR-064), erasure with
  legal holds, retention job and compliance drafts in `docs/compliance/`
  (ADR-065). Task 5 done locally: rollback rehearsal of all 45 roadmap
  migrations, restore drill, `/api/health`, delivery and webhook panels, p95
  measured (ADR-066). Task 6 done: every journey on desktop and phone,
  cross-browser smoke, visual baselines, accessibility fixes; 115 browser
  tests and 1,884 unit/database tests passing (ADR-067). Pen test, staging
  scans, legal review and real backups are H7.1-H7.5. Business-flow review
  against the three PDFs (`docs/BUSINESS-FLOW-REVIEW.md`): flow correct, 5
  defects fixed (ADR-068); owner decisions OD-27 to OD-32 taken and built
  (ADR-069). Task 7 done locally: environment matrix, runbooks, headers
  verified on a production build, staging start-up defect fixed (ADR-070).
- **Phase 6 built** (2026-11-19) on `phase-6-admin-ads`: Admin permissions with
  maker-checker (ADR-058), cases and disputes with two-person GDPR exports
  (ADR-059), advertising in designated slots (ADR-060), KPIs, integrations
  health and security events (ADR-061), agencies and the Admin A5
  verification (ADR-062). Every exit-gate item is proven by tests; owner
  checks pending (`docs/phases/PHASE-6-REPORT.md`).
- **Phase 5 built** (2026-11-19) on `phase-5-sale-buyers` (re-listing completed projects,
  buyer experience, reviews, trust features). Built so far: re-listing and
  sale handoff (ADR-052), offers and viewings (ADR-053), reviews from
  qualifying interactions with Admin moderation, and the verified badge and
  stars on listing cards (ADR-054), and the server-computed track record with historical ROI behind an Admin flag (ADR-055), and saved searches with daily email alerts plus the maps provider switch (ADR-056), and the for-sale sitemap, structured data and image allowlist (ADR-057). Every exit-gate item is proven by tests (buyer journey E2E on phone and desktop, axe checks, full suite green); owner checks pending. The owner does every manual
  check after the last phase; the running list is `docs/MANUAL_CHECKS.md`.

## 2026-11-18 website redesign (branch `design-refresh`)

- Whole-site UI redesigned to a clean, light, modern look from the owner's two
  reference images (ADR-071, spec `docs/design/WEBSITE-DESIGN-SPEC.md`): new
  tokens (deep teal accent), Instrument Serif headline accent, new header,
  footer, landing page, auth shell, portal/admin shells and marketplace pages.
  Typecheck, lint and all 1,356 unit tests pass; integration tests need a local
  test DB; Playwright and an in-browser review are still to run.

## 2026-11-17 update

- **Phase 1 Task 4 (Companies House check) done** on `phase-1-roles-access`
  (ADR-024): Agents check their company at `/agent/company`; Admin reviews and
  overrides at `/admin/agents/companies`. Mock provider locally; the live key is
  pending (BLOCKERS). OD-19 decided: invited Agents need a verified or
  Admin-approved company before submitting listings.
- **Task 5 (existing agents migration) done** (ADR-025, resolves OD-02):
  notify → confirm → Admin authorise at `/admin/agents/migration`. Full suite
  93 files / 1,196 tests pass.
- **Task 6 (KYC/AML provider) done** (ADR-026): Sumsub adapter and mock,
  signed idempotent webhook at `/api/webhooks/kyc`, Landlord and Investor
  "Verify my identity". Provider choice is OD-20; keys pending (BLOCKERS). Full
  suite 96 files / 1,237 tests pass.
- **Task 7 (verified badge) done** (ADR-027): Admin-awarded blue tick at
  `/admin/badges`, suggested after KYC or company verification, removed
  automatically when that verification fails. Full suite 98 files / 1,264 tests
  pass.
- **Task 9 (suspend/reinstate) done** (ADR-028): fixed a defect that stopped
  Admin deactivation working at all; reason required; suspension revokes all
  sessions, including refreshed ones. Full suite 99 files / 1,275 tests pass.
  Phase 1 tasks done: 1–7 and 9 of 13.
- **Task 10 (notification preferences) done** (ADR-029): catalogue keyed to the
  Q12 chain, `/account/notifications`, `shouldNotify()` for later phases. Full
  suite 101 files / 1,291 tests pass.
- **Task 11 (MFA) done** (ADR-030): TOTP mandatory for Admin and Solicitor,
  optional for others; hashed recovery codes; 15-minute re-authentication for
  sensitive Admin actions. **Admin sign-in now needs an authenticator app.**
  Full suite 103 files / 1,311 tests pass.
- **Task 12 (secure upload pipeline) done** (ADR-031): quarantine, magic-byte
  check, ClamAV/mock scan, private storage, 5-minute signed downloads, Admin
  limits. Production uploads stay off until S3 and ClamAV exist. Full suite 105
  files / 1,341 tests pass.
- **Task 8 (profiles) done** (ADR-032): profiles for every account, anonymous
  public IDs, investors private by default, server-computed track record, photos
  via the secure pipeline. Full suite 107 files / 1,369 tests pass.
- **Task 13 (permission-matrix harness) done** (ADR-033). **All 13 Phase 1 tasks
  are implemented**; full suite 108 files / 1,432 tests pass. Phase 1 has not
  exited: it waits on the Phase 0 manual auth test, applying the Phase 1
  migrations to development and running the browser tests, and the pending
  keys/decisions (see the Phase 1 report's exit-gate table).
- **Phase 0 closed 2026-11-18**: the owner's manual authentication test passed on
  development (Supabase Auth email via Resend SMTP, test sender). Phase 1
  migrations applied to development the same day.

## 2026-11-16 update

- **Phase 0:** every exit-gate item has passed or been carried to a named later
  phase (ADR-019) except the owner's manual authentication test (steps 1–3,
  part of 4, 6 and 7). The development project is fully reconciled: inspector
  221 PASS / 0 FAIL and the Prisma schema is up to date. Automated login,
  logout, generic-error and rate-limit checks pass after fixes in `67ad6c5`.
- **Phase 1** started in parallel (ADR-020) on `phase-1-roles-access`, beginning
  with Task 1 (roles and schema). It cannot exit, and nothing is merged to
  `main` or deployed, until Phase 0 passes.
- The sections below are the 2026-11-04 snapshot and are kept for history.
  **Development mode:** Local-first; production deployment remains deferred.

> This report separates the sprint-tracker baseline from newer work in the
> working tree. A feature appearing in source code or a phase report does not
> mean it has been merged, deployed, or passed the full release exit gate.
> Credentials and contents of local environment files are intentionally not
> included.

## Executive summary

PropLink is a UK distressed-property marketplace and investor/agent platform.
The foundation, agent listing workflow, public marketplace, and database-backed
search are substantially implemented. Buyer-facing offers, viewings, messaging,
and deal-tracking have also been added.

The Phase 0 implementation groups for Supabase Auth/RLS, security foundations,
marketplace/search, Admin/KYC/Flipper, and Phase 3 fixtures have been committed
locally on `phase-0-stabilise`. They have not been pushed or deployed.

The project is therefore best described as **feature-rich but mid-migration and
not production-ready**. Phase 0 security work is underway on
`phase-0-stabilise`; its exit gate has not passed. Its live tracker is behind
the implementation, staging security has a documented temporary exception,
and owner-only staging and manual authentication checks remain.

## Phase 0 current checkpoint

- Approved inventory: [Phase 0 inventory](./phases/PHASE-0-INVENTORY.md).
  Verification and gate results: [Phase 0 report](./phases/PHASE-0-REPORT.md).
- The inventory and implementation plan were approved. Six feature-group
  commits are local to `phase-0-stabilise`; nothing was pushed or deployed.
  Phase 1 has not started. Only the owner-confirmed disposable
  `127.0.0.1:55432/proplink_test` database was migrated and seeded for
  integration tests; no staging or production database was touched.
- Supabase Auth is the sole runtime auth system. Supabase login, logout, email
  confirmation, recovery, role, and identity-consistency unit tests pass;
  unused Auth.js packages and type augmentation have been removed.
- Shared authorization guards, global route rate limiting, security headers,
  Turnstile/email mocks, fail-closed compliance flags, append-only AuditLog
  migration, secret checks, and provider documentation are implemented on the
  branch. The two Phase 0 migrations were applied only to the disposable local
  test database and remain unapplied on staging and production.
- Latest Phase 0 verification: `npm run test` passed **79 files / 1,000 tests**
  against the confirmed disposable local database; typecheck, repository-wide
  lint (zero errors/warnings), production build, and `npm run
check:client-secrets` passed. The report records actual command output.
- The Gitleaks empty-example allowlist is scoped to the three requested files;
  its synthetic non-empty key probe remains detectable. Staged Gitleaks scans
  for all six committed implementation groups passed. The earlier full-disk
  scan also found ignored local environment and generated files; these were
  not opened, so a clean full-disk scan is not claimed.
- `npm audit --audit-level=high` previously passed with 21 moderate findings
  and no high/critical findings. `check-env --phase=0` remains blocked by local
  `AUTH_SECURITY_SECRET` and `APP_ORIGIN` configuration.
- No authenticated staging response, fresh Supabase Security Advisor result,
  staging RLS report, or manual end-to-end auth parity run is available. These
  owner-only checks, plus Gitleaks review and integration-test environment
  verification, prevent Phase 0 exit approval.

## Progress by area

| Area                             | Current status                                              | Summary                                                                                                                                                                                                                                                                                |
| -------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foundation and database          | Established baseline complete                               | Next.js 16, TypeScript, Tailwind, Prisma 7, PostgreSQL/PostGIS, schema, migrations, seeds, core auth/RBAC, admin foundation, and GDPR basics.                                                                                                                                          |
| Agent portal and listings        | Sprint 2 documented complete                                | Listing wizard, image upload abstraction, listing status workflow, admin moderation, agent profile and credibility pages, enquiries, leads, analytics, and seeded property catalogue.                                                                                                  |
| Marketplace and search           | Search Tasks 3.1–3.2 documented complete                    | Server-rendered `/marketplace`, parameterized PostgreSQL search, text/trigram matching, filters, geographic queries, sorting, pagination, count endpoint, and URL-synced filters.                                                                                                      |
| Buyer portal                     | Implemented beyond the original sprint plan                 | Buyer portal includes saved properties, affordability tooling, viewing requests, offers, messaging, and deal tracking. Messaging is not realtime; price history uses explicitly labelled sample data.                                                                                  |
| Maps and commute                 | Incomplete / blocked                                        | Interactive map and commute-time tasks require Google Maps browser key, APIs, and quotas. Saved-search alerts are also outstanding.                                                                                                                                                    |
| Supabase Auth and authorization  | Supabase runtime active; release gates remain               | Supabase server/browser/proxy clients, `profiles` identity bridge, server-verified roles, shared authorization guards, and RLS changes are present. Auth.js dependencies have been removed after focused flow tests; Admin/Solicitor MFA and external parity verification remain open. |
| Investor, KYC, and Flipper flows | New implementation present; release status not established  | Local work includes investor subtype onboarding, KYC submission and review, Flipper opportunities/offers/acquisitions, refurbishment project costs/milestones, and resale workflow. Syndicate payments remain prohibited.                                                              |
| Admin operations                 | A1/A3/A4 documented verified; A5 implemented but incomplete | Admin shell, KYC studio, listing/resale moderation, users, and agents are documented. A5 browser, responsive and accessibility verification passed in Phase 6 (ADR-062); agencies are managed as company-level groups.                                                                 |
| AI, Stripe, intelligence, launch | Not complete per sprint tracker                             | These planned capabilities have not reached their documented sprint exit gates. Production rollout is deferred.                                                                                                                                                                        |

## Verified baseline details

### Foundation and core marketplace

- Four primary roles: `BUYER`, `AGENT`, `INVESTOR`, and `ADMIN`; Admin is not
  self-serve.
- Server-side role and ownership checks, credentials authentication, email
  verification/reset flows, audit logging, and basic GDPR controls.
- Prisma/PostgreSQL with PostGIS and full-text search support.
- Agent listing creation/editing, draft/review/live lifecycle, media upload
  abstraction, moderation, public property detail pages, enquiry handling, and
  agent leads/analytics.
- Deterministic demo catalogue documented as 40 properties across 12 UK cities.

### Search and Buyer experience

- Search service uses parameterized SQL with PostgreSQL full-text search,
  `pg_trgm`, and PostGIS.
- Filters cover price, EPC, region/type, bedrooms, ROI, distress tags, and
  geographic area; results are paginated and URL-shareable.
- Search endpoints: `GET /api/search` and `GET /api/search/count`.
- Buyer features include viewing requests, offers, saved listings, agent
  messaging, affordability calculations, and deal tracking.
- Messaging persists but does not push in realtime. Price-history figures are
  sample data rather than Land Registry data.

## Newer implementation in the working tree

Recent implementation and security documents describe:

- **Supabase foundation:** `profiles` UUID identity linked to Supabase Auth,
  compatibility with existing user IDs, server-verified identity, investor
  subtype (`FLIPPER`, `SYNDICATE`, `BOTH`), additive migrations, and
  operation-specific RLS policies.
- **Investor onboarding and KYC:** trusted subtype assignment, investor portal
  states, KYC document submission, admin review, private document access,
  audited decisions, and race-safe approval/rejection.
- **Flipper workflows:** opportunities and offers, agent acceptance, acquisition
  completion, refurbishment project budgeting/costs/milestones, and a distinct
  resale listing that preserves the original listing history.
- **Admin modernization:** admin navigation/shell, KYC review studio, listing
  and resale queues/review pages, and server-backed user/agent administration.

These are not all at the same verification level. Phase 1 and Phase 2 are
documented as staging-passed. The newer application phases have implementation
reports and tests, but no single end-to-end release sign-off covers the complete
application. Local commits do not imply staging verification or deployment.

## Security, compliance, and provider constraints

- **Syndicates are expression-of-interest only.** No real money is moved for
  pledges; `SYNDICATE_PAYMENTS_ENABLED=false` must remain enforced.
- **KYC is server-side gated.** Protected investment operations require an
  active Investor with the appropriate subtype and approved authoritative KYC.
- **Money is integer pence** in GBP amount fields.
- **KYC documents are private.** Provider secrets and service-role credentials
  must remain server-only and outside source control.
- **Staging exception:** Supabase-managed PostGIS objects/extensions still have
  Security Advisor findings. The blocker report documents disabled staging Data
  API as a compensating control and says the exception does not carry into
  production. Its stated review date, 2026-10-21, has passed; obtain a fresh
  review before enabling the Data API or proceeding toward production.
- **External integrations:** mock/fallback paths exist for storage, geocoding,
  static maps, email, and caching. Real AWS, Google Maps, Resend, Redis, and
  realtime provider usage is incomplete or optional as documented.

## Verification snapshot

Earlier sprint and phase reports contain historical test totals. The latest
Phase 0 closeout results are:

- `npm run test` passed **79 files / 1,000 tests** against the owner-confirmed
  disposable `proplink_test` database on loopback. `npm run test -- tests/unit`
  passed **78 files / 971 tests**.
- TypeScript typecheck, repository-wide lint (zero errors and warnings),
  production build with process-only dummy provider values, and
  `npm run check:client-secrets` passed.
- The database URL guard rejects non-local or non-test targets before test
  queries. No staging or production database was touched.
- The latest requested Gitleaks disk scan reported 38 findings in ignored
  local environment files and generated `.next` artifacts; those files were
  not opened. The two tracked documentation hits were empty environment
  declarations and have a narrow line-pattern allowlist; a synthetic
  non-empty key remains detectable. Staged scans for all six implementation
  commits found no leaks. No clean full-disk scan is claimed.
- A5 responsive/accessibility browser verification remains incomplete because
  an authenticated Admin session was not established.
- During the 2026-11-03 status review, a read-only `SELECT 1` database probe
  succeeded. This only confirms basic connectivity; it does not verify the
  homepage search/count query or the full application flows.

The Phase 0 exit gate remains open pending fresh staging security evidence and
manual authentication-flow testing. The integration-test database was
positively verified as a disposable local database. See the Phase 0 report for
exact check results and owner-run instructions.

## Repository and documentation state

At the time of this snapshot:

- The active branch is `phase-0-stabilise`. Six implementation-group commits
  are local; no push or deployment has occurred. The final documentation group
  includes this status update.
- The original 231-entry worktree was inventoried and grouped before changes
  were approved. The resulting commits were reviewed one group at a time; no
  local `.env` file was included (`.env.example` is a template).
- The original living tracker remains behind the newer implementation reports.
  Reconcile sprint status and remaining scope before planning the next phase.
- The A5 report records 753 passing tests and incomplete visual verification;
  the sprint tracker’s earlier test totals describe an older baseline.

## Recommended next steps

1. **Complete the Phase 0 exit gate.** Run the owner-only staging checks and
   complete the manual authentication flow in [the Phase 0 report](./phases/PHASE-0-REPORT.md).
2. **Complete Admin verification.** Establish an authorized test Admin session
   and complete the required route/viewport and accessibility checks.
3. **Resolve staging security follow-up.** Review the expired exception with
   Supabase Support/product owner; do not carry the staging exception to
   production.
4. **Finish Sprint 3 Maps/commute and saved-search work** when the required
   Google Maps credentials/APIs are available, or formally update the scope and
   fallback plan.
5. **Keep launch gates closed** until migration, security, compliance, KYC,
   privacy, E2E, and deployment exit criteria have been explicitly passed.

## Source documents

- [Product context](./CONTEXT.md)
- [Architecture](./ARCHITECTURE.md)
- [Live sprint tracker](./sprints/STATUS.md)
- [Sprint progress sheet](./sprints/SPRINT-TRACKER.md)
- [Sprint 3 log](./sprints/SPRINT-03.md)
- [Blockers](./BLOCKERS.md)
- [Human tasks](./HUMAN_TASKS.md)
- [Secure workflow implementation plan](./implementation/PROPLINK-IMPLEMENTATION-PLAN.md)
- [Admin modernization roadmap](./implementation/ADMIN-MODERNIZATION-ROADMAP.md)
- [A5 verification record](./implementation/ADMIN-A5-VERIFICATION.md)
- [Phase 3 RLS policy matrix](./security/PHASE-3-RLS.md)
