# Developer Brief v3.0 — where the work stands

**Last updated:** 2026-12-15

Read this first when picking the v3.0 work back up. It is kept up to date at
the end of every working session. The plan is `docs/BRIEF-V3-PHASE-PLAN.md`;
the decisions are in `docs/adr/ADR-091-*.md` to `ADR-094-*.md`. The brief itself is `docs/business/PropLink_UK_Developer_Brief_v3.0.pdf`.

## Start here next time

1. ~~Bring the development database back.~~ Done 2026-12-14: the owner
   resumed the paused Supabase project. The pooler took a few minutes after
   the restore before it accepted connections.
2. ~~Apply the two new migrations to development.~~ Done 2026-12-14; all 79
   migrations are applied there. Still not applied to staging or production.
3. ~~Check the new screens in a browser.~~ Done 2026-12-14 at desktop
   width against development (see the session log). Phone width checked
   2026-12-16 (night), see the session log; saving the Admin settings form
   is still unchecked.
4. ~~Review and commit.~~ Done 2026-12-16: commit `04c73e5` on
   `design-refresh` holds all of it (ADR-083 to ADR-109). Pushed to `origin`
   2026-12-16, without the brief PDF (see the last session entry).
5. **V3-0 to V3-7 are built, V3-2 task 8 included** (2026-12-16,
   ADR-111; its live picture provider waits on OD-67). The V3-7 exit gate
   is **not met**:
   see item 7.
6. **Owner decisions that unblock V3-6 in production:** the call provider
   (OD-62), agreement template wording (OD-63), and VAPID keys for web push
   (`docs/BLOCKERS.md`). Until then calls and push are hidden in production
   and every draft needs the Solicitor's own wording.

7. **What closes v3.0 (all the owner's):** the legal sign-offs in
   `docs/compliance/V3-LEGAL-GATES.md` (every gated feature is now off in
   production, ADR-109; none has a sign-off), the lawyer's wording (OD-63, OD-65), the retention
   periods (OD-64), and the manual checks in `docs/MANUAL_CHECKS.md` under
   "Brief v3.0". Owner tasks are H9.1 to H9.5 in `docs/HUMAN_TASKS.md`.

## What is built

| Phase | Built                                                                                                     | Record           |
| ----- | --------------------------------------------------------------------------------------------------------- | ---------------- |
| V3-0  | Scoring engine, Admin platform settings (versioned), stored scoring runs with override and appeal         | ADR-091          |
| V3-0  | Public page `/how-scoring-works`; Admin page `/admin/settings/platform`                                   | ADR-091          |
| V3-0  | Investor-buys (Flipper) routes retired: 404 whatever the flags; data kept                                 | ADR-094          |
| V3-1  | Solicitor application, documents, fee schedule versions, Admin review, subscription                       | ADR-095          |
| V3-1  | Applicant support chat; Solicitor profile with firm and fees; new chats wait for Admin authorisation      | ADR-095, ADR-096 |
| V3-0  | Brief recorded as source of truth (AGENTS.md, CONTEXT.md, phase prompts); nine contradictions OD-51–59    | ADR-094          |
| V3-2  | Agent competition rounds: timed window, offers without a visit, timeline field, live count                | ADR-092          |
| V3-2  | Scoring at the deadline, Landlord score table, shortlist of up to three, visits only for the shortlisted  | ADR-092          |
| V3-2  | Hourly job `/api/jobs/agent-competitions`; old listings keep the earlier rules as `LEGACY` rounds         | ADR-092          |
| V3-2  | Asking price, valuation-gap alert, RICS offer (recorded), Admin queue `/admin/valuation-gaps`             | ADR-093          |
| V3-2  | Landlord agrees the price; publishing gate; agreed price is the fixed purchase price; future vision       | ADR-093          |
| V3-3  | Lead Investor competition (see the session log)                                                           | ADR-097          |
| V3-4  | Solicitor competition, 1% fee (flag off), Solicitor chats, agreement kinds, client-account view           | ADR-098 to 102   |
| V3-5  | Co-Investor competition                                                                                   | ADR-103          |
| V3-5  | Reviews for every pair, AI review help, appeals, complaints, badges, leaderboards, perks, achievements    | ADR-104          |
| V3-6  | Booked calls in chat (mock provider), contact-detail detection, chat rules check                          | ADR-105          |
| V3-6  | Agreement drafting for Solicitors with AI help; AI use recorded on each agreement                         | ADR-106          |
| V3-6  | Web push for new messages (mock sender)                                                                   | ADR-107          |
| V3-7  | v3.0 permission matrix, server-only table check, retention rules, rollback rehearsal of all 18 migrations | ADR-108          |
| V3-7  | "Your results" page with an appeal for every competition; privacy and terms drafts; legal-gates register  | ADR-108          |

## What is checked, and what is not

Checked on 2026-12-07 against a throwaway local Postgres (Docker):

- All migrations apply from empty, including the two new ones.
- Full suite passes: 181 files, 2,194 tests (unit and real-database).
- `/how-scoring-works` loads in Chromium at desktop and phone width.
- The new signed-in pages redirect anonymous visitors to login.

Checked on 2026-12-14 in Chromium at desktop width against development,
with no page or server errors: the Agent banner (open, scored,
shortlisted), the offer form and sending an offer, the Landlord score table
and Shortlist button, the Agent's visit tab before and after shortlisting,
and the Admin settings page.

Not checked:

- ~~The new signed-in screens at phone width.~~ Swept at 375px on
  2026-12-16 (night): `phone-sweep.spec.ts` plus the existing phone specs.
- Saving the Admin settings form (the page was only viewed).
- The real-database tests since the 2026-12-14 fixes.
- The migrations are applied to development (2026-12-14), **not** to
  staging or production.

## Not started

- ~~V3-2 task 8~~: built 2026-12-16 (ADR-111), mock picture provider only
  until the owner chooses one (OD-67).
- ~~V3-2 small gaps~~: built 2026-12-16 (ADR-110): the "scores are ready"
  and "you are shortlisted" emails, and `/admin/agent-rounds`.
- **V3-7:** built; exit gate waits on the owner (Start here, item 7).
- **V3-6 left for later:** the live call provider adapter (OD-62), the live
  web push sender (VAPID keys), real agreement wording (OD-63), the
  lawyer's stay-on-platform clause (OD-65). Build order: `docs/BRIEF-V3-PHASE-PLAN.md`
  "Build order"; feature list: `docs/BRIEF-V3-FEATURE-STATUS.md`.
- Shared docs were brought in line in V3-7 (2026-12-15): `ARCHITECTURE.md`
  (through ADR-108), `CONTEXT.md`, `PROJECT-STATUS.md`, `sprints/STATUS.md`,
  `MANUAL_CHECKS.md`, `HUMAN_TASKS.md`.

## Waiting on the client

Choices made by the developer that the client should confirm:

- Agent valuations score by closeness to the middle valuation, not "highest
  wins".
- A member with no reviews gets half marks on reviews.
- Percentage fees are compared on the middle valuation of the round.
- "Timeline" means weeks to sale.
- A shortlist entry cannot be removed.
- An agent declined in an earlier round may offer again in a new round.
- Placeholder defaults: Solicitor weights (fee 60, reviews 40), Co-Investor
  weights (amount 40, share asked 30, reviews 20, proof of funds 10), 4
  booked calls a month, Top Rated at 4.5 stars over 5 reviews.
- Settings changes need one Admin, not two.

- OD-60 defaults (ADR-104): the Admin resolving a member case decides
  "upheld"; it counts for 365 days; a penalised entry ranks last.
- Badge thresholds and the two subscriber perks (both off).
- V3-6 (ADR-105 to ADR-107): calls are booked at least 15 minutes and at
  most 60 days ahead, for 15 to 60 minutes; a month is a UTC calendar month;
  Landlords and Buyers have no call limit of their own; recording is not
  offered at all; contact details are never shown, even after signing; a
  chat with a typed phone number or email is warned about and logged, not
  blocked; the AI fills figures and adds notes but writes no clauses; a
  push says only "You have a new message."

Also open: the four deviations listed in the plan, and the nine contradictions now logged as OD-51 to OD-59.

## Files changed

### New files

- `docs/BRIEF-V3-PHASE-PLAN.md`, `docs/V3-RESUME.md`
- `docs/adr/ADR-091-platform-settings-and-scoring-engine.md`
- `docs/adr/ADR-092-agent-competition-rounds.md`
- `prisma/migrations/20261207000000_platform_settings_and_scoring/`
- `prisma/migrations/20261207010000_agent_competitions/`
- `src/services/scoring/` (`engine.ts`, `settingsSchema.ts`,
  `platformSettings.ts`, `runs.ts`)
- `src/services/landlord/agentCompetition.ts`
- `src/app/admin/settings/platform/` (`page.tsx`, `SettingsForm.tsx`,
  `actions.ts`)
- `src/app/(marketing)/how-scoring-works/page.tsx`
- `src/app/agent/marketplace/[id]/CompetitionBanner.tsx`
- `src/app/landlord/listings/[id]/proposals/CompetitionPanel.tsx`,
  `ShortlistButton.tsx`
- `src/app/api/jobs/agent-competitions/route.ts`
- `tests/unit/scoring-engine.test.ts`, `scoring-runs.test.ts`,
  `agent-competition.test.ts`
- `tests/integration/agent-competition-db.test.ts`
- `tests/helpers/agent-competition-fixtures.ts`

### Existing files edited

These already had uncommitted changes from other work; the edits here are
small and additive. Check the diff before committing.

- `prisma/schema.prisma`: five new models and three enums appended; two
  columns and two relations on `AgentProposal`; one relation on
  `LandlordListing`. The Prisma formatter was run on the file.
- `src/services/landlord/marketplace.ts`: timeline field, round rules in
  `submitProposal`, competition data in `getMarketplaceListing`.
- `src/services/landlord/mandates.ts`: `chooseAgent` checks the round.
- `src/services/landlord/siteVisits.ts`: `requestVisit` checks the shortlist.
- `src/app/agent/marketplace/[id]/page.tsx`, `ProposalForms.tsx`,
  `src/app/agent/marketplace/actions.ts`
- `src/app/landlord/listings/[id]/proposals/page.tsx`,
  `src/app/landlord/listings/actions.ts`
- `vercel.json`: one cron entry.
- Tests: `tests/unit/agent-marketplace.test.ts`, `mandates.test.ts`,
  `site-visits.test.ts`, `private-listing-boundary.test.ts`;
  `tests/integration/agent-marketplace-db.test.ts`, `chat-db.test.ts`,
  `mandates-db.test.ts`, `site-visits-db.test.ts`;
  `tests/helpers/project-fixtures.ts`.

## How to run the checks again

Unit tests need nothing:

```bash
npm run typecheck
npx vitest run tests/unit
```

Real-database tests use the throwaway Postgres (memory only; Docker Desktop
must be running). In Git Bash:

```bash
export TEST_POSTGRES_PASSWORD=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')
docker compose -f docker-compose.test.yml up -d --wait
export DATABASE_URL="postgresql://proplink_test:${TEST_POSTGRES_PASSWORD}@127.0.0.1:55432/proplink_test"
export DIRECT_URL="$DATABASE_URL"
npx prisma migrate deploy
npx vitest run --project main
docker compose -f docker-compose.test.yml down --volumes --remove-orphans
```

## Session log

### 2026-12-14 (latest): V3-1 finished

- Applicant support chat with Admin (`20261214020000`), Solicitor profile
  section, chat Admin authorisation restored with a held opening message
  (ADR-096, `20261214030000`). Both migrations applied to development,
  rollbacks rehearsed. Full suite 185 files / 2,220 tests pass; twice a run
  reported 2 tests not passed with no failure shown (not reproduced; watch
  for it). Browser checks passed for all three.

### 2026-12-14 (earlier): status file, V3-0 task 3, V3-1

- Wrote `docs/BRIEF-V3-FEATURE-STATUS.md` from the brief's status labels and
  an audit of the code; added the alignment section and build order to the
  plan (co-investor AI ranking and chat Admin authorisation are Confirmed).
- Retired the investor-buys routes (ADR-094).
- Built V3-1 tasks 1, 2, 3, 5, 7 (ADR-095, migration
  `20261214010000_solicitor_membership`, applied to development). Full
  suite on the throwaway database: 185 files, 2,218 tests pass; rollback
  rehearsed. Browser check passed; dev now has a test Solicitor
  `solicitor-check-1797238007025@proplink.test` (approved, firm "Harbour &
  Vale Solicitors"). Development's Supabase refuses `.test` addresses at
  sign-up, so that account was created in SQL like the seed accounts.

### 2026-12-14 (last): V3-0 tasks 1 and 2

- The owner confirmed the brief came from the client. Moved it to
  `docs/business/`; `AGENTS.md`, `docs/CONTEXT.md` and
  `docs/PROPLINK_PHASE_PROMPTS.md` now name it first (ADR-094); logged
  the nine contradictions as OD-51 to OD-59.

### 2026-12-14 (later): V3-2 tasks 5 to 7

- Built the asking price, valuation-gap alert and RICS offer, price
  agreement and publishing gate, and the future-vision report (ADR-093,
  OD-49, OD-50, migration `20261214000000_price_agreement_and_future_vision`).
- Tests: `tests/unit/price-agreement.test.ts`,
  `tests/integration/price-agreement-db.test.ts`; property-reports and
  the private-listing boundary test updated. Full suite on the throwaway
  database: 183 files, 2,209 tests pass. Rollback rehearsed and re-applied.
- Migration applied to development (80 migrations). Browser check at
  desktop width, no page errors: on "Fire-damaged mid-terrace, Leeds" the
  Landlord set £200,000, chose Alice Agent; the agent accepted and submitted
  a report valuing £160,000 and proposing £165,000; a 20% gap alert was
  raised; the Landlord asked for a RICS valuation and agreed £165,000; the
  Admin queue showed the alert; the agent published at £165,000 (project
  `f6ff5ae9-1ff9-4fde-ade7-f045d57e566c`); the investor saw the future
  vision with the label. That listing now has an active mandate, an
  agreement and a published project on development.
- Not done: task 8; phone width; the e2e specs were not run against the
  new gate (the fixtures for the DB tests insert an agreed price).

### 2026-12-14

- The owner resumed the development Supabase project; applied
  `20261207000000_platform_settings_and_scoring` and
  `20261207010000_agent_competitions` with `npm run db:deploy`.
- Browser check with Playwright (the linked Chrome is on another machine):
  `agent@` sent an offer on "Fire-damaged mid-terrace, Leeds"
  (`5eed0001-…-0001`); the round's close time was moved into the past in the
  database to score it (85/100); `landlord@` shortlisted the agent. That
  shortlist entry cannot be removed (database guard), so this listing stays
  in that state on development. Opening "Probate semi, Birmingham"
  (`…-0002`) as the agent started an open round there.
- Fixed from the check: the Agent visit tab said "visit before you propose"
  and showed a needs-attention dot in a round where the agent cannot visit
  yet (`src/app/agent/marketplace/[id]/page.tsx`); the Landlord's
  side-by-side comparison now shows the timeline to sale
  (`src/app/landlord/listings/[id]/proposals/page.tsx`).
- Fixed a date-dependent test: `tests/unit/agent-competition.test.ts`
  started failing after 2026-12-09 because some calls read the real clock;
  the clock is now pinned to the fixtures' date. Unit suite: 138 files,
  1,987 tests pass. Real-database tests not re-run.
- Open point for the client: the Landlord page's "Highest valuation" card
  sits beside scoring that favours the valuation closest to the middle.

### 2026-12-07

- Read the brief and compared it with the code; wrote the phase plan and
  tagged every task with its source.
- Built V3-0 tasks 4 to 6 (ADR-091) and V3-2 tasks 1 to 4 (ADR-092).
- Applied all migrations to a throwaway local database and ran the full
  suite; fixed a clash with OD-28 (the Landlord may renew with the former
  agent without waiting for a new round).
- Could not test signed-in screens: the development Supabase project did
  not resolve.

## Session 2026-12-14 (later): V3-3 Lead Investor competition — complete (ADR-097)

- Migration `20261214040000_lead_competition` applied to dev (rollback rehearsed). Service `src/services/projects/leadCompetition.ts`; job `/api/jobs/lead-competitions` (cron `50 * * * *`).
- Legacy rule: a project that has ever had a nomination finishes under OD-13; `nominateLead` refuses every other published project.
- Screens: Investor project page panel and proposal form, "Open for Lead proposals" / "My Lead proposals" on /investor/projects, Agent round panel (count while sealed, anonymous ranking after), `/admin/lead-competitions` (proof queue, live rounds and override, appeals), dashboard queue "Proof of funds".
- Concurrency: the offer update requires the scoring run it read, so the job and a visitor scoring at once never clash. The offer window starts no earlier than the close.
- Tests: full suite on the Docker DB, 186 files / 2,231 tests pass. Browser check on dev 4/4 (investor@ proposal on "Fire-damaged three-bed terrace…", agent@ count only, Admin accepted the proof). That proposal stays on dev in an OPEN round closing 2026-12-17.
- Open: upheld-complaint penalty (OD-60).
- **Next: V3-4** (solicitor competition, read-only workspace after close, solicitor chats, client account, 1% fee behind a flag).

## Session 2026-12-15: V3-4 part 1 — Solicitor competition and 1% fee (ADR-098, ADR-099)

- Migrations applied to dev (rollbacks rehearsed on the Docker DB): `20261215000000_platform_fee`, `20261215010000_solicitor_competition`, `20261215020000_solicitor_subscription_guard`.
- **1% fee:** `src/services/projects/platformFee.ts`, settlement shares net − fee, fee row written first in the settlement transaction, shown in agreement, ledger and statements. Off until `PLATFORM_FEE_ENABLED=true` (OD-61, legal check §14).
- **Solicitor competition:** `src/services/projects/solicitorCompetition.ts`; round opens when the Lead confirms; job `/api/jobs/solicitor-competitions` (cron `55 * * * *`). Screens: Solicitor dashboard "Invitations to bid" / "Your bids", Lead and Agent panel with "Raise a conflict", `/admin/solicitors/competitions`, dashboard queue "Solicitors to appoint".
- Legacy projects (Lead nominated before ADR-097) keep the Lead's choice of firm; tests use `legacyLead` from `tests/helpers/lead-competition-fixtures.ts`.
- Bug fixed: the subscription guard refused Solicitor subscriptions (V3-1 gap).
- Tests: full suite on the Docker DB, 188 files / 2,244 tests pass; tsc and eslint clean. Browser check on dev 2/2 (Admin page and queue, Lead and Agent pages render). No dev project has a confirmed Lead yet, so the bidding screens were checked by DB tests only.
- Owner to confirm (Interpreted): per-project bids, fee + reviews decides, Admin confirms appointment. Proposed: work-type mapping, rotation by last appointment, no experience minimum.
- **Next: rest of V3-4** — task 3 read-only workspace after completion, 4 confirmed fee in the agreement (use `confirmedSolicitorFee`), 5 agreement types, 6 solicitor chat pairs, 7 client-account view, 9 agent pay, 10 solicitor dashboard.

### 2026-12-15 (later): V3-4 tasks 3, 4, 6 (ADR-100)

- Migration `20261215030000_solicitor_chats` applied to dev (rollback rehearsed): pair type `SOLICITOR_PARTY`, guard and pair matrix.
- Solicitor chats: "Message the Solicitor" on the Landlord, Agent and Investor project pages; "Chat with the people on this project" on the Solicitor workspace. Chats need Admin authorisation and stay readable for both sides after close.
- Closed workspace: after an Admin closes the appointment the Solicitor still reads the records (banner, no forms); finished appointments link to them. Old test in `solicitors-db` updated to this rule.
- Agreement shows the appointed Solicitor's confirmed fee and disbursements.
- Tests: full suite on Docker; new `solicitor-chat-db` (2) and extended `solicitor-competition-db` (4) pass. Browser smoke on dev passes (no dev project has an active Solicitor yet).
- **Next: V3-4 tasks 5 (agreement types), 7 (client-account view), 9 (agent pay), 10 (Solicitor dashboard).**

### 2026-12-15 (later still): V3-4 tasks 5 and 9 (ADR-101)

- Migration `20261215040000_agreement_kinds_agent_fee` applied to dev (rollback rehearsed on Docker).
- Agreement kinds: the project agreement plus Landlord–Agent, Landlord–investors, Agent–investors, Lead–Co-Investors (zero shares, parties per kind, one open per kind). Kind select on the Solicitor's prepare form.
- Agent's sales fee in the project agreement (defaults to the mandate's fee; Solicitor may override; frozen once sent). `recordSale` deducts it before net profit; DB trigger holds it to the signed agreement. Bonus = the Agent's profit share.
- Settlement test figures updated (mandate fee 1.25% in fixtures); worked example kept (£230k sale with £5k agreed fee → £55k → £550 → £54,450).
- Tests: new `agreement-kinds-db` (2), unit `platform-fee` extended; full suite 190 files / 2,249 tests pass.
- (Tasks 7 and 10 followed the same day; see below.)

### 2026-12-15 (end of day): V3-4 tasks 7 and 10 (ADR-102) — V3-4 complete

- Migration `20261215050000_client_account` applied to dev (rollback rehearsed on Docker).
- Client-account view on the Solicitor workspace: received / paid out / held, source-of-funds check per pledge (flag when money arrived before the check passed), payments out (party or named outsider; void once). Parties see their own check and payments on their project pages.
- Solicitor home: one card per active project (KYC of parties, agreements out for signature, held funds, settlement stage, corrections awaiting Admin, unread Solicitor chats).
- Tests: new `client-account-db` (2). Full suite 191 files / 2,251 tests pass; tsc clean; eslint only the 2 old warnings. Browser smoke on dev passed (Solicitor home, Investor and Agent project pages).
- **Next: V3-5** (Co-Investor competition is the biggest gap; then reviews and badges), then V3-6, V3-2 task 8, V3-7.

### 2026-12-15 (night): V3-5 tasks 1–2 — Co-Investor competition (ADR-103)

- Migration `20261216000000_co_investor_offers` applied to dev (rollback rehearsed on Docker).
- Sealed Co-Investor offers on competition-Lead projects; ranked by the engine; filled top-down at close; a gap opens a new round. Admin page `/admin/co-investor-rounds` (proof checks; removal needs project oversight). Hourly job `/api/jobs/co-investor-rounds`.
- Direct Co-Investor pledges now refused on those projects (service 409 + DB guard). Test helpers changed: `fundedProject` joins the Co-Investor by offer (`{ lead: "legacy" }` for direct pledges); `coInvestorsJoin` in `tests/helpers/co-investor-fixtures.ts`.
- Tests: new `co-investor-competition-db` (5). Full suite 192 files / 2,261 tests pass; tsc clean; eslint only the 2 old warnings. Browser smoke on dev passed (Admin page, investor invest tab).
- **Next: V3-5 tasks 3–9** (reviews for every pair, AI review help with appeal, complaints and penalties, badges, leaderboards, perks, achievements), then V3-6, V3-2 task 8, V3-7.

### 2026-12-15 (afternoon): V3-5 tasks 3–9 — reputation (ADR-104) — V3-5 complete

- An earlier session the same day built this and stopped before recording
  it; this session checked it and wrote the records.
- Migration `20261217000000_reputation` is applied to dev (92 migrations).
  Rollback rehearsed on a fresh Docker database (it refuses to run while
  reputation records exist, so use an empty database to rehearse).
- Built: reviews for every project pair with a request email at sale; AI
  review advice (mock provider in tests); one appeal per review; case
  outcome UPHELD / NOT_UPHELD with the penalty in all four competitions
  (OD-60 built with defaults); badges and daily job `/api/jobs/badges`
  (cron `20 3 * * *`); public `/leaderboards`; perks settings (off);
  Achievements panel on every role home; Co-Investor expected versus actual.
- Tests: unit 142 files / 2,028 pass. Full suite on Docker: 194 files /
  2,272 tests pass on the second run. The first run had 1 failure in
  `works-db` ("confirm: This offer has expired or was already decided" from
  `leadByCompetition`); it passed alone and on the re-run. Not explained:
  likely the same intermittent problem noted on 2026-12-14. tsc clean;
  eslint only the 2 old warnings.
- Browser: new spec `tests/e2e/reputation.spec.ts` passes 5/5 on dev at
  desktop width (leaderboards, Agent / Investor / Landlord home and
  `/account/reviews`, Admin `/admin/reviews` and settings). Run it with a
  dev server on port 3100: `PORT=3100 npx playwright test reputation --project chromium`.
- Not checked in a browser: writing a review, an appeal and resolving a
  complaint (no sold project on dev; covered by the database tests), the
  Solicitor home, phone width.
- **Next: V3-6**, then V3-2 task 8, V3-7.

### 2026-12-15 (evening): V3-6 — calls, contact details, AI drafting, push (ADR-105 to ADR-107) — V3-6 complete

- Three migrations, all applied to dev (95 migrations) and to nothing else:
  `20261218000000_booked_calls`, `20261219000000_agreement_drafts`,
  `20261220000000_push_subscriptions`. Migrate, rollback and re-apply
  rehearsed on a fresh Docker database.
- Built:
  - Booked calls inside a chat (`src/services/calls/`, `CallsPanel`):
    request, propose, accept, decline; join link only inside the window and
    the monthly limit; a missed call costs nothing; no recording; decision
    summary posted to the chat. Mock provider only (OD-62).
  - Contact-detail detection (`src/lib/contactDetails.ts`): warning before
    sending, log for Admins on `/admin/chats`, never blocked.
  - Agreement drafting (`src/services/agreementDrafts/`,
    `AgreementDraftPanel` on the Solicitor's project page): placeholder
    templates (OD-63), figure checks, optional AI fill with no names sent,
    Solicitor edits and approves, approved text becomes the PDF, `aiUsed`
    on the agreement, database guard.
  - Web push (`src/services/push/`, switch on `/account/notifications`):
    mock sender only.
  - Solicitors now get chat notifications (they were missing from the chat
    roles); new notification event `chat.call`.
- Tests: tsc clean; eslint only the 2 old warnings; unit 145 files / 2,091
  pass (before the push work; the full run below covers it). Full suite on
  Docker: 199 files / 2,343 tests pass.
- The intermittent "confirm: This offer has expired or was already decided"
  failure is explained and worked round. `leadByCompetition` confirms 15
  days in the future; when another test file reads open rounds at the real
  time in the same moment, that reader makes the offer, which then expires
  before the future date. Test-only: production has one clock. The fixture
  now confirms again at the real time. `confirmLead` also logs
  `LEAD_CONFIRM_REFUSED` with the step. The fix did not fire in the last
  run, so it is reasoned, not observed.
- Browser: `tests/e2e/v36.spec.ts` passes 3/3 on dev at desktop width (push
  switch, calls panel and contact warning in an Agent chat, Admin
  contact-detail card, mock room refusing an unsigned link).
- Not checked in a browser: booking and joining a call end to end, the
  Solicitor's draft panel and approving a draft (covered by the database
  tests), a real push notification (no live sender), phone width.
- Not tested against the real Anthropic API: `draftAgreement` (the mock and
  the service around it are tested).
- If the dev server reloads every page in a loop ("HMR hash mismatch"),
  stop it and move `.next/dev` away; it is only a cache. This happened
  once this session.
- **Next: V3-2 task 8, V3-7.**

## Session 2026-12-15 (night): V3-7 hardening — built; exit gate not met (ADR-108)

- **Task 1:** `tests/integration/v3-permissions-db.test.ts`: 29 v3.0 actions
  called as all six roles on the real database, every v3.0 table checked
  server-only (RLS on, no client grant, no policy), no client role can run a
  guard function. 31/31 pass.
- **Task 2:** `tests/e2e/v3-pipeline.spec.ts`, added to the `mobile`
  Playwright project: 10/10 pass on desktop and phone against development
  (result page, appeal, Admin decision, the member sees the answer; v3.0
  Admin, member and public pages with axe). It found red page-header badges
  below 4.5:1 contrast; fixed in `AdminPageHeader.tsx`. Each run leaves one
  decided appeal and one scoring run in development (append-only tables).
- **Task 3:** `node scripts/rehearse-rollbacks.mjs --from 20261207000000` on a
  scratch database: all 18 v3.0 migrations rolled back and re-applied, schema
  identical (3,504 items). Retention: idle push devices deleted after 180
  days; losing proof-of-funds documents, discarded drafts and old call
  records counted for review (`docs/compliance/RETENTION.md`, OD-64).
- **Task 4:** audit in ADR-108. Only Lead Investors could appeal. New page
  `/account/results` (linked for Agents, Investors and Solicitors) shows every
  own result with factor scores and an appeal; Admins decide them in the
  existing queue. Privacy draft updated; DPIA section 7 added.
- **Task 5:** the draft terms page gains plain summaries; the lawyer's
  clauses are still needed (OD-65).
- **Task 6:** `ARCHITECTURE.md`, `CONTEXT.md`, `PROJECT-STATUS.md`,
  `sprints/STATUS.md`, `MANUAL_CHECKS.md` (new Brief v3.0 section, all
  unticked) and `HUMAN_TASKS.md` (H9.1 to H9.5).
- **Legal gates:** `docs/compliance/V3-LEGAL-GATES.md`. No item has a written
  sign-off. Three are off or not built; co-investor offers, one Solicitor
  for all parties, automatic Lead and Co-Investor winners and worldwide
  registration are live in the code with no switch (OD-66).
- **Checks:** typecheck clean; eslint clean on `src` and `tests`; full unit
  and database suite 201 files, 2,376 tests: all pass after one existing
  test of the Investor menu was updated for the new link (that one file was
  re-run on its own, not the whole suite again).
- **Not done: the full browser suite.** Two attempts against the local dev
  server. With default workers pages timed out; with two workers the machine
  ran low on memory and the server was stopped part-way, so the remaining
  tests failed on a dead server. The result says nothing either way. Run it
  in CI (a production build), or locally spec by spec.
- **No new migration.** Nothing changed in any database schema.
- **Next:** owner items in "Start here" 7; V3-2 task 8 if wanted.

## Session 2026-12-15 (late night): legal switches (ADR-109)

- The owner asked the developer to decide OD-66. Three switches added, on
  outside production and off in production until set to true:
  `LEAD_COMPETITION_ENABLED`, `SOLICITOR_COMPETITION_ENABLED`,
  `CO_INVESTOR_OFFERS_ENABLED`. Guards sit on sending a Lead proposal, a
  Solicitor bid, a Co-Investor offer, and appointing a round's Solicitor.
- Checks: typecheck and lint clean; `tests/unit/legal-gates.test.ts` 5/5;
  unit suite 146 files, 2,098 tests pass. The database tests were not re-run
  after this change (the switches are on in tests, so behaviour there is
  unchanged: reasoned, not observed).
- Still open: the full browser suite (run it in CI), the manual checks,
  the sign-offs themselves.

## Session 2026-12-15 (later still): browser suite, spec by spec (part done)

Run against the local dev server, one spec at a time, desktop Chromium.
The machine ran low on memory twice and the server was stopped; 26 of 30
specs ran.

- **Pass (19):** smoke, landing, auth-pages (after the fix below),
  week2-auth, week2-admin, portals, buyer-journey, phase5-buyer,
  agent-company-check, agent-invites, agent-leads-analytics,
  agent-listing-wizard, agent-migration, agent-profile-hub,
  billing-subscribe, case-workflow, kyc-provider, mandate-accept,
  reputation. Earlier the same day: v3-pipeline (desktop and phone) and v36.
- **Fixed:** `auth-pages` expected three sign-up roles; Solicitor was added
  in V3-1 (ADR-095). The test now expects four.
- **Fail, older tests not updated when the app changed (not V3-7 code):**
  - `private-listing-leakage` (2 of 5): expects the Agent to see the street
    before acceptance (changed by ADR-083) and the old proposal form labels
    (changed in V3-2).
  - `investor-project` (1): the publish form does not open; likely the V3-2
    rule that the Landlord agrees the price first (ADR-093). Not confirmed.
  - `marketplace-detail` (1 of 6) and `chat-realtime` (1): expect HTTP 404
    but get 200. Next keeps status 200 when `notFound()` runs after a
    loading state has started streaming (ADR-077 added loading states). The
    page shown is still "not found"; only the status code differs. Worth a
    decision: these pages hide private records, and a 404 is cleaner.
- **Fail, cause not found:** `admin-moderation` (2): the "Approve Listing"
  button never appeared; `marketplace-search` (1 of 13): the distress-tag
  filter returned no results (may be the development data).
- **Not run:** `journeys`, `visual`, and the phone, Firefox and Safari runs
  of smoke and journeys.
- Do not run this on the local machine again without more free memory; use
  CI (a production build).

## Session 2026-12-16: browser suite finished, spec by spec

Against the owner's dev server on port 3000 (`PORT=3000`), one spec at a
time. Every spec and browser project has now run at least once.

- **Pass:** v3-pipeline again on desktop and phone (5 + 5); smoke on Firefox
  and Safari (4 + 4); phone smoke 3 of 4; plus the 19 desktop specs listed
  in the previous entry.
- **Fixed, found by `journeys`:** on the Agent dashboard each "needs your
  attention" item had `role="status"` on the `<li>`, which removed its
  list-item role and failed the axe "list" rule. The role now sits inside
  the item (`src/app/agent/page.tsx`). The Agent journey passes.
- **Fail, cause known, not fixed:**
  - `journeys` Investor step: the project page took longer than 15 seconds
    to open on the dev server (it did open). The three steps after it did
    not run, so Buyer, Solicitor and public pages in this spec are unchecked.
  - Phone `smoke` (1): picks the first marketplace link, which is the
    desktop menu link and is hidden on a phone. A test fault.
  - `visual` (5): screenshots differ from the stored ones by about 46%; the
    stored ones predate the design refresh or come from another machine.
  - The older failures in the previous entry (`private-listing-leakage`,
    `investor-project`, the two 404 status checks).
- **Unstable on the dev server, no single cause:** `admin-moderation` failed
  three different ways in three runs (button not found, approval still
  processing after 15 seconds, sign-in timing out); `v36` passed 3 of 3
  earlier and 2 of 3 now (no message box in the first chat it opened);
  `marketplace-search` distress filter (1).
- The timing failures need a production build to judge; that is what the
  Playwright config and CI use.

## Session 2026-12-16 (later): committed; three older browser tests updated

- **Committed** everything as `04c73e5` on `design-refresh` (pushed later the same
  day). Before it: typecheck clean, lint clean (the 2 old warnings), unit
  suite 146 files / 2,098 tests pass, no secrets found. The real-database
  tests were not re-run (Docker Desktop was not running).
- **Tests updated to match the app** (run on a local dev server, port 3100):
  - `investor-project`: the setup now adds the Agent's report and the
    Landlord's agreed price (ADR-093); the purchase amount is read, not
    typed. Passes 1/1.
  - `private-listing-leakage`: the Agent no longer expects the street before
    acceptance (ADR-083); the proposal form is opened on its tab and the
    timeline is filled (ADR-092); clean-up removes the round. The form test
    passes.
  - Phone `smoke`: picks a marketplace link that is visible. Passes 4/4.
- **Still failing on the dev server:** the three crawl tests in
  `private-listing-leakage` (Buyer, Investor, Agent). Each finishes its
  40-page crawl with nothing found, then runs out of its 150 seconds on the
  last private URLs. A timing failure; judge it on a production build (CI).
  A timed-out run skips nothing in clean-up (`afterAll` still runs).
- **Not touched:** the `visual` screenshots (re-record them where CI runs),
  the two 404-versus-200 checks (needs a decision), `admin-moderation`,
  `v36`, `marketplace-search`, the `journeys` Investor step.

## Session 2026-12-16 (last): pushed, without the brief PDF

- `origin` (the developer's fork) is a **public** GitHub repository, and a
  fork of a public repository cannot be made private. So the brief,
  `docs/business/PropLink_UK_Developer_Brief_v3.0.pdf`, was taken out of the
  two unpushed commits and added to `.gitignore`. It stays on the
  developer's machine; a fresh clone does not have it. The commits are now
  `04c73e5` (the work) and `ae6f273` (the test fixes).
- Three earlier client PDFs in `docs/business/` were already public on this
  branch before today. Whether they should stay is the owner's decision;
  removing them from history needs a forced push.
- CI runs only on pushes to `main` and on pull requests, so this push
  started no CI run. Open a pull request to get one.
- Pull request #4 (`design-refresh` into the fork's `main`):
  https://github.com/Mukthar-Ahammed/proplink/pull/4. Not merged.
- The first CI run failed its audit on three new `cross-spawn` advisories
  (one critical, two high; Windows only, through ESLint and Prisma's dev
  tooling). Fixed by an override to 7.1.2 in `package.json`. The files the
  branch changes were also formatted with Prettier (CI checks them).
- Second CI run: typecheck, lint, unit tests and production build pass;
  Semgrep and secret scanning pass. **Playwright did not run:** it needs
  the repository variable `E2E_ENABLED=true` and the `E2E_*` database and
  Supabase secrets, which only the owner can set. Until then the
  timing-sensitive browser tests stay unjudged.

## Session 2026-12-16 (afternoon): V3-2 small gaps built (ADR-110)

- Emails: "scores are ready" to the Landlord and to each Agent who offered
  (own score and rank only), sent once by the request that closes the
  round; "you are shortlisted" to the Agent. New events
  `competition.scored` and `competition.shortlisted`.
- `/admin/agent-rounds` (project oversight, in the Review queues menu):
  live and recent rounds with the full scored table; a one-time change of
  the top-ranked agent with a reason. The Landlord's table marks
  "PropLink's pick after review" and the Landlord is emailed; the choice
  stays theirs. Appeals are still decided on `/admin/lead-competitions`.
- No migration. Checks: typecheck and lint clean; unit 146 files / 2,108
  tests; full suite on Docker 202 files / 2,392 tests with one failure in
  `v3-retention-db`, a parallel-run flake (`privacy-db` runs the same job).
  That test now checks what is left; both files pass alone. Browser:
  `v3-pipeline` 5/5 on desktop against development, now including the new
  page.
- Not checked in a browser: the Landlord's "pick after review" badge (no
  dev round has an override), the emails themselves (mock mailer).
- Left in V3-2: task 8 (AI before/after images, optional).

## Session 2026-12-16 (evening): V3-2 task 8 built (ADR-111)

- Optional "Before and after pictures" section on the Agent's report
  editor: pick a report photo, describe the works (no address), get an
  "after" picture. Watermarked in the pixels ("ILLUSTRATIVE" tiled, and a
  band "ILLUSTRATIVE ONLY - AI-GENERATED") by `src/lib/png.ts`, a
  dependency-free PNG reader and writer. Labelled again on the Landlord's
  and investors' report views. Up to 6 per report, 10 an hour, and each one
  spends from the daily AI budget.
- Goes into the next submitted version (`illustrations` in the snapshot).
  An AI picture can't be added as a property photo or used as a "before".
- Provider: `AiProvider.illustrateRenovation` is optional; only the mock
  has it. In production the section says "not available yet" until the
  owner picks a picture service (OD-67).
- Migration `20261221000000_report_illustrations` (one table, with
  rollback) applied to development.
- Checks: typecheck and lint clean; full suite on Docker 204 files / 2,401
  tests pass; new browser test `report-illustrations.spec.ts` passes
  against development.
- Not checked in a browser: the Landlord's and investors' "Before and
  after" panel (covered by the database test); phone width.
- **V3-2 has no build task left.**

## Session 2026-12-16 (night): phone-width sweep and launch checks

- New browser test `tests/e2e/phone-sweep.spec.ts`: at 375px, the signed-in
  pages no other spec opened on a phone (Agent, Landlord, investor, buyer,
  and the Admin pages `admin-a5` does not cover). It found, and this
  session fixed:
  - **Every Landlord and investor page was 8–12px wider than a 375px
    screen**: the top bar's portal link and Sign out did not fit.
    `SiteHeader` now uses slightly smaller gaps and padding below the
    `sm` width (unchanged from `sm` up).
  - **Detail pages with a tab marked "needs your attention" were up to
    344px too wide on a phone**: the hidden screen-reader text escaped the
    scrolling tab bar. `DetailTabs` is now `relative` (as `DataTable`).
  - **Labels not tied to their field** (axe `select-name`): the shared
    `Input` and `Select` now give the field an id when the caller passes
    none, so every label names its control; the two filters on
    `/admin/resales` are linked too.
  - **Tables that scroll sideways but a keyboard could not reach** (axe
    `scrollable-region-focusable`): five tables (Admin agent invites,
    company checks, migration, an agent's marketplace records, and the
    returns panel) are now focusable named regions, as `DataTable`.
- `report-illustrations.spec.ts` now also records a submitted version and
  opens the **Landlord's** "Before and after" panel at desktop and 375px.
  It found that the "Illustrative" badge failed colour contrast on the grey
  card; the picture cards are now white. Investors' view: still only the
  database test.
- Not pages: `/investor/flip` is a 404 by design (ADR-094);
  `/investor/syndicates` redirects to `/investor`; `/buy/messages` goes
  to `/messages`.
- Rollback rehearsal on Docker: `scripts/rehearse-rollbacks.mjs --from
20261207000000` — **all 19 v3.0 migrations** (to
  `20261221000000_report_illustrations`) rolled back and re-applied, schema
  identical (3,522 items).
- Checks: typecheck and lint clean; unit tests 2,114 pass. Browser, against
  development: `phone-sweep` 5/5, `report-illustrations` 2/2, `admin-a5`
  4/4 (four widths), `smoke` and `v3-pipeline` on the phone project 9/9.
- The deploy steps are already in `docs/runbooks/DEPLOY-AND-ROLLBACK.md`
  (staging first, migrations before code, owner approval for production).
