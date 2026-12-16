# PropLink UK — Developer Brief v3.0: phase plan for the remaining work

**Written:** 2026-12-07. **Status:** proposal, not yet approved by the owner.

**Source:** `docs/business/PropLink_UK_Developer_Brief_v3.0.pdf`, compared with the code
on `design-refresh`. The comparison was made from the schema, the services
folder and keyword searches; the app and tests were not run.

This plan covers only what the brief asks for and the code does not yet do.
Phases are named **V3-0 to V3-7** so they do not clash with the existing
Phases 0–7 in `docs/PROPLINK_PHASE_PROMPTS.md`. The master rules in that file
(security baseline, rate limiting, mocks for every provider, additive
migrations, thin routes, integer pence) apply to every phase here.

## How to read the source tags

Each task carries a tag saying where it comes from.

| Tag                       | Meaning                                                                                 |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `[Brief §N]`              | Asked for in that section of the Developer Brief v3.0.                                  |
| `[Brief §N; proposal: …]` | The feature is in the brief; the named detail is the developer's suggestion.            |
| `[Proposal]`              | Not in the brief. Suggested by the developer, usually because of what is already built. |
| `[Deviation: …]`          | The plan differs from what the brief says. Needs the owner's agreement.                 |

The phase split, sizes, dependencies and every exit gate are developer
proposals: the brief suggests only three broad phases (§12) and gives no
acceptance criteria. The "Owner decisions needed" lists come from Brief §13
and §15 unless marked.

The four deviations are: the co-investor ranking method (V3-5 task 2), call
recording (V3-6 task 5), chat file types (V3-6 task 8) and never showing
contact details after signing (V3-6 owner decisions). A fifth point is a
stricter reading rather than a change: the 1% fee is built but switched off
until the legal check (V3-4).

ADR and OD numbers are deliberately not assigned in this plan. Take the next
free number when the work starts, because other sessions add them too.

## Alignment with the brief's status labels (2026-12-14)

The feature-by-feature list is `docs/BRIEF-V3-FEATURE-STATUS.md`. Rules:
Confirmed → build as written; Interpreted → build, owner confirms; Proposed →
build the default; Open → do not build (a placeholder Admin setting only where
the app needs one to run). Changes to this plan that follow:

- **Co-investor ranking** (V3-5 task 2) is Confirmed as "AI ranks offers". No
  longer a deviation: the AI service ranks, the deterministic V3-0 score is
  given to it and stored as the explanation, the mock ranks by that score, and
  Admin can override (§7 explainable and logged).
- **Chat needs Admin authorisation** (§9, Confirmed): restored in V3-1 for new
  chat pairs; existing open threads stay open (OD-53).
- **Call recording** (§9, Confirmed: "no recording unless both agree"): calls
  are not recorded; no recording feature is built. No longer a deviation.
- **Chat file types** (§9, Proposed "unrestricted"): any document or media
  type is accepted, malware-scanned and always served as a download;
  executables and scripts stay blocked for safety. Owner may change it.
- **Contact details after signing** (§9, Proposed "if at all"): default is
  never shown.
- **Refurbishment-only** (§2, Confirmed): V3-0 task 3 goes ahead — the
  investor-buys routes are removed from navigation and kept off by flag; no
  data is deleted (OD-59).
- **1% platform fee** (Confirmed) is built; it stays behind a flag until the
  legal check (§14, Open).

### Build order

| Order | Work                                                                                        | Why first                     |
| ----- | ------------------------------------------------------------------------------------------- | ----------------------------- |
| 1     | V3-0 task 3: retire investor-buys flows from navigation                                     | Small; Confirmed              |
| 2     | V3-1: solicitor application, fee schedule, Admin queue, support chat, subscription, profile | Unblocks V3-4                 |
| 3     | V3-3: Lead-first visibility, sealed proposals, proof of funds, winner                       | Next workflow step after V3-2 |
| 4     | V3-4: solicitor competition, workspace and chat, client account, 1% fee                     | Needs V3-1 and V3-3           |
| 5     | V3-5: co-investor offers and AI ranking, reviews with AI, badges, boards                    | Needs V3-3 and V3-4           |
| 6     | V3-6: booked calls, contact detection, AI drafting, push notifications                      | Needs V3-4                    |
| 7     | V3-2 task 8 and small gaps; V3-7 hardening, security review, release checks                 | Last                          |

Each step ships with: additive migration + rollback, RLS on new tables,
server-side role checks, rate limits on mutations, audit entries, unit and
real-database tests, a browser check, and doc updates (ADR, OD, resume file).

## Summary

| Phase | Scope                                                      | Size   | Brief phase | Depends on |
| ----- | ---------------------------------------------------------- | ------ | ----------- | ---------- |
| V3-0  | Adopt the brief, settle contradictions, shared foundations | Small  | 1           | —          |
| V3-1  | Solicitor as a registered, paying member                   | Large  | 1           | V3-0       |
| V3-2  | Agent competition, valuation gap, future-vision report     | Medium | 1           | V3-0       |
| V3-3  | Lead Investor competition and proof of funds               | Large  | 1           | V3-0, V3-2 |
| V3-4  | Solicitor competition, solicitor chat, 1% fee              | Large  | 1           | V3-1, V3-3 |
| V3-5  | Co-Investor competition, reviews, badges and leaderboards  | Large  | 2           | V3-3, V3-4 |
| V3-6  | Booked calls, contact-detail detection, AI drafting        | Large  | 2           | V3-4       |
| V3-7  | Hardening, legal gates and release checks                  | Medium | —           | all        |

V3-1 and V3-2 touch different parts of the code and can run in parallel.
The brief's Phase 3 (masked calling, deeper analytics, extra regions) is out
of scope here.

---

## V3-0: Adopt the brief and build the shared foundations

**Goal:** make v3.0 the working source of truth and build the two pieces every
later phase reuses: Admin-editable settings and an explainable scoring engine.

### Tasks

1. **Source of truth.** `[Brief cover page; proposal: the repo steps]` Move the brief PDF to `docs/business/`, update the
   source-of-truth order in `AGENTS.md` and `docs/CONTEXT.md`, and add a
   traceability table (brief section → V3 phase) to the phase prompts. One ADR
   records that v3.0 replaces the TRD and Clarification Answers where they
   differ.
2. **Settle the contradictions.** `[Proposal]` Each row below reverses a recorded decision.
   Log each as an open decision with the stated default, and get the owner's
   answer before the phase that needs it.

   | Existing decision                                       | Brief v3.0                                    | Needed by |
   | ------------------------------------------------------- | --------------------------------------------- | --------- |
   | Lead Investor chooses the solicitor firm (OD-41)        | Competition on fee and reviews                | V3-4      |
   | Agent nominates the Lead, Admin approves (OD-13)        | Sealed proposals, automatic winner            | V3-3      |
   | Chats need no Admin authorisation (OD-46, ADR-089)      | "Active subscription and Admin authorisation" | V3-1      |
   | Solicitor uses project updates only (OD-15)             | One-to-one chat with each party               | V3-4      |
   | PropLink takes no referral fee (ADR-086)                | 1% of net profit deducted by the solicitor    | V3-4      |
   | Lead Investor pays the solicitor's fees by card (OD-44) | Who pays is open (§15)                        | V3-4      |
   | Lead pledges first, at least 10% (OD-47)                | Not mentioned                                 | V3-5      |
   | Agent valuation private to the Landlord (OD-40)         | Landlord must agree the price before publish  | V3-2      |
   | Flipper (investor buys) flows exist behind a flag       | Refurbishment-only                            | V3-0      |

3. **Refurbishment-only.** `[Brief §2; proposal: retiring the Flipper flows]` Confirm with the owner that the Flipper acquisition
   flows are retired. Default: keep `FLIPPER_FLOWS_ENABLED=false`, hide the
   routes and do not delete data.
4. **Platform settings.** `[Brief §7, §12; proposal: maker-checker and applying only to new competitions]` One Admin-managed, audited settings store for scoring
   weights per competition, the valuation-gap threshold, competition windows,
   the confirmation deadline, call limits per tier and badge thresholds.
   Changes go through the existing maker-checker permission model and apply
   only to competitions opened after the change.
5. **Scoring engine.** `[Brief §7; proposal: one shared engine with a fixed formula]` One service that takes a competition type, the entries
   and the weights in force, and returns a score out of 100 with a per-factor
   breakdown. Every run is stored: inputs, weights, result, time. It supports
   Admin override with a reason, and an appeal record. No AI is needed for the
   ranking itself; scores come from a published, deterministic formula.
6. **Public "How scoring works" page** `[Brief §7; proposal: a dedicated page]` that reads the weights from settings.

### Exit gate

- The owner has answered, or accepted the default for, every row in the table.
- Settings changes are audited and versioned; a test proves an open
  competition keeps the weights it started with.
- The scoring engine has unit tests for ties, missing factors and overrides.

---

## V3-1: Solicitor as a registered, paying member

**Goal:** a solicitor applies in the app, is approved by an Admin, pays a
subscription and has a member profile. Replaces the Admin-built firm panel
and the "firm names its solicitor" email link as the way in.

### Tasks

1. **Application.** `[Brief §2, §6]` Public "Apply as a solicitor" form creating an account in
   an applicant state: firm details, SRA number, regulatory details, insurance.
   Documents go through the existing secure upload pipeline. No documents by
   email.
2. **Admin review queue.** `[Brief §6]` Approve, reject or request changes, each with a
   reason and a notification email ("received", "approved", "re-upload
   needed"). An Admin can upload a document on the applicant's behalf, with an
   audit entry.
3. **Published fee schedule.** `[Brief §2, §6; proposal: dated versions and re-approval on change]` A structured schedule (fixed fee per work type,
   plus disbursements) is required before approval. The Admin checks it;
   changes after approval create a new dated version and need re-approval.
4. **Support chat with Admin** `[Brief §2, §6]` for applicants, free of the subscription rule.
   New chat pair type.
5. **Solicitor subscription.** `[Brief §2, §8; proposal: no invitations to bid without an active subscription]` Add `SOLICITOR` to the subscription audience,
   plans and the billing pages. An approved solicitor without an active
   subscription cannot be invited to bid.
6. **Member profile.** `[Brief §7, §10]` Firm logo, firm details, published fees, region and
   experience (both used as filters in V3-4), ratings.
7. **Migration of existing firms.** `[Proposal]` Map current panel firms and appointed
   solicitors to the new model so live projects keep their solicitor.
   Additive only; the old tables stay.
8. **Solicitor dashboard:** application status `[Brief §5]`, fee schedule, subscription.

### Owner decisions needed

- Subscription price for solicitors (§13); default: Admin sets it later.
- Whether existing panel firms must re-apply; default: no, they are migrated
  as approved and asked to add a fee schedule. `[Proposal]`

### Exit gate

- Browser test: apply → upload → request changes → re-upload → approve →
  subscribe → profile visible.
- Permission-matrix tests: an applicant sees nothing of any project.
- Existing appointed solicitors still reach their projects after migration.

---

## V3-2: Agent competition, valuation gap and the future-vision report

**Goal:** agents compete on a published score; the landlord shortlists and
chooses; the price is agreed before anything is published.

### Tasks

1. **Competition window.** `[Brief §4 step 2; proposal: window length as an Admin setting]` Each approved listing opens a 24–48 hour window
   (Admin setting). Eligible agents are notified. Proposals gain a timeline
   field alongside fee and valuation.
2. **Scoring.** `[Brief §4 step 2, §7]` Combined score out of 100 with breakdown, using the V3-0
   engine. Suggested weights: reviews 30, fee 30, valuation 25, timeline 15.
   Optional minimum fee floor as a setting.
3. **Live counts** `[Brief §7; proposal: no identities or figures shown]` on the listing ("four agents have offered"), with no
   identities and no figures.
4. **Shortlist.** `[Brief §4 step 2; proposal: revisiting the visit-before-proposing rule]` The landlord shortlists up to three agents for free
   valuation visits, then chooses one. This replaces the current rule that an
   agent must visit before proposing (OD-39), so that rule needs revisiting.
5. **Valuation-gap alert.** `[Brief §4 step 4, marked Proposed there; proposal: record only, no payment in the app]` When the asking price and the valuation differ by
   more than the threshold (default 10%), alert the Admin queue and offer the
   landlord an independent RICS valuation. The offer is recorded only; no
   payment in the app.
6. **Price agreement.** `[Brief §4 step 3; proposal: storing the time and report version]` The landlord must explicitly agree the price before
   the agent can publish. Stored with time and the report version.
7. **Future-vision report.** `[Brief §4 step 5]` Extend the agent property report with an
   itemised budget, target finish date, forecast sale value with comparables,
   and a fixed "estimates, not promises" label. The published version is
   locked; edits create a new dated version (versioning already exists).
8. **AI before/after images** `[Brief §4 step 5; proposal: watermark and spend budget]` (optional for the agent), watermarked and
   labelled "illustrative", through the AI service interface with a mock and
   a spend budget.
9. **Dashboards:** landlord sees `[Brief §5]` offers with scores; agent sees own score and
   rank.

### Owner decisions needed

- Landlord picks, guided by score (default), versus fully automatic (§15).
- Gap threshold and who pays for the RICS valuation (§15).
- Final agent weights (§15).

### Exit gate

- Browser test: listing approved → three agents propose → scores shown →
  shortlist → visit → choose → price agreed → report published and locked.
- A fourth shortlist attempt is refused server-side.
- Gap alert fires above the threshold and not at or below it (the brief says "more than"; ADR-093).

---

## V3-3: Lead Investor competition and proof of funds

**Goal:** replace agent nomination with sealed proposals and an automatic,
explainable winner.

### Tasks

1. **Lead-first visibility.** `[Brief §4 step 6; proposal: requiring an active subscription]` A published project is visible only to Lead
   Investors with approved KYC and an active subscription. Landlord details
   and the exact address stay hidden.
2. **Sealed proposals.** `[Brief §4 step 7; proposal: hiding from the agent and database-level enforcement]` Each lead submits: plan or changes to the agent's
   plan, budget, timeline, profit split offered, and proof of funds. The
   property price is fixed and not editable. Proposals are invisible to other
   leads and to the agent until the window closes. Enforce this in the
   database (RLS), not only in the UI.
3. **Proof of funds.** `[Brief §4 step 7, §8; proposal: an unapproved proof cannot win]` Upload of a bank statement or bank letter through the
   secure pipeline. New Admin queue to approve or reject, with a reason. An
   unapproved proof excludes the proposal from winning.
4. **Ranking and winner.** `[Brief §4 step 7, §7]` V3-0 engine. Suggested weights: return 35,
   timeline 25, funds and record 25, reviews 15. An investor with an upheld
   complaint ranks behind every clean investor. The top entry wins
   automatically when the window closes.
5. **24-hour confirmation.** `[Brief §4 step 7]` The winner has 24 hours to confirm, otherwise
   the next-ranked proposal is offered. A scheduled job handles the deadline.
6. **Override and appeal.** `[Brief §7; proposal: losers see their own breakdown]` Admin may override with a reason; losers see
   their own score breakdown and may appeal.
7. **Retire agent nomination** `[Proposal]` for new projects. Projects already in
   nomination finish under the old rule.
8. **Dashboards:** projects open `[Brief §5]` for proposals, my proposals and rank,
   proof-of-funds status.

### Owner decisions needed

- Final lead weights (§15).
- What makes a complaint "upheld" and who decides; default: an Admin with the
  cases permission, through the existing cases module.
- Whether the lead still pledges first at 10% (OD-47).

### Exit gate

- Permission test: no lead, agent or landlord can read another lead's
  proposal before the window closes.
- Tests for the deadline job: confirm, lapse to next, no eligible proposals.
- Every automatic decision has a stored, readable explanation.

---

## V3-4: Solicitor competition, solicitor chat and the 1% platform fee

**Goal:** the solicitor is chosen by competition, talks to every party, and
settlement includes the platform fee.

### Tasks

1. **Invitation to bid.** `[Brief §4 step 8, §7; proposal: subscribed and no-conflict filters]` After the lead confirms, invite eligible solicitors
   (approved, subscribed, matching region and experience, no declared
   conflict). Each confirms a fixed fee and disbursements for this project.
2. **Selection.** `[Brief §4 step 8, §7; proposal: rotation meaning least recently appointed, and keeping the conflict check]` Score on fee and reviews; rotation breaks ties (the
   solicitor who was appointed least recently wins). Keep the existing
   conflict check: the agent and the lead can each raise a conflict before
   appointment.
3. **Workspace.** `[Brief §2, §4 steps 8 and 14]` On appointment the Admin opens the project workspace (the
   per-project access model already exists). It closes on completion and
   becomes read-only.
4. **Fee in the agreement.** `[Brief §2, §6]` The confirmed fee and disbursements are written
   into the agreement and locked. A change needs every party's recorded
   consent.
5. **Agreement types.** `[Brief §4 step 9, §6]` Landlord–agent, landlord–investor, agent–investor and
   investor–co-investor as distinct templates in the existing e-signature
   flow, with a download for signed copies.
6. **Solicitor chat.** `[Brief §2, §6]` New chat pair types so the landlord, agent, lead,
   co-investor and buyer can each chat one-to-one with the solicitor of their
   own project, only after appointment. No group rooms. Threads become
   read-only when the project closes. Database rules must stop any chat with
   a solicitor on another project.
7. **Client-account view.** `[Brief §6]` Funds in and out and the source-of-funds check
   status, recorded by the solicitor. Tracking only; no money in the app.
8. **Settlement with the platform fee.** `[Brief §4 step 13, §8; proposal: ledger entry type and checking the purchase figure]` Settlement order becomes: sale price,
   less costs and the agent's fee, less the landlord's agreed price, gives net
   profit; 1% platform fee; the rest shared per the signed agreement. Add a
   platform-fee ledger entry type and show the fee in the agreement. Check the
   existing "purchase" figure in the sale record against the refurbishment-only
   model.
9. **Agent pay.** `[Brief §8]` Sales fee percentage and profit bonus recorded in the
   agreement and carried into settlement.
10. **Solicitor dashboard:** invitations `[Brief §5]` to bid, active projects, parties and
    KYC status, documents awaiting signature, funds view, ledger, messages,
    settlement breakdown.

### Owner decisions needed

- Solicitor weights, and automatic versus Admin-confirmed appointment (§15).
- Who pays the solicitor: settlement deduction, lead investor or shared
  (§15). This decides whether the card-payment path (ADR-087) stays.
- Legal sign-off that the 1% fee is not a prohibited referral fee under SRA
  rules (§14). **Build behind a flag, off by default, until confirmed.**
  `[Proposal: the brief marks the fee Confirmed and lists the legal check separately]`

### Exit gate

- Settlement test reproduces the brief's worked example exactly: £250,000
  sale → £55,000 net profit → £550 fee → £54,450 to share.
- Permission tests for every solicitor chat pair, including the cross-project
  refusal.
- Tie-break rotation is deterministic and tested.

---

## V3-5: Co-Investor competition, reviews, badges and leaderboards

**Goal:** funding fills by ranked offers; reputation becomes visible and
earns rewards.

### Tasks

1. **Co-investor offers.** `[Brief §4 step 9, §7; proposal: part-filling the last offer]` An offer is an amount plus the profit share asked.
   Rank on amount, lower share asked, reviews and proof of funds, then fill
   the funding target top-down. The last accepted offer may be part-filled.
   The existing pledge capacity guard stays.
2. **"AI ranks offers".** `[Deviation: Brief §2 and §4 step 9 say AI ranks the offers]` Use the deterministic V3-0 engine and keep AI for
   the written explanation only, in line with OD-16. Admin override for
   obvious problems, with a reason.
3. **Reviews for every pair.** `[Brief §10]` Agents rate investors and solicitors;
   landlords rate agents; investors rate agents and solicitors; solicitors
   rate agents, investors and co-investors. Requested automatically at
   completion.
4. **AI review assistance.** `[Brief §2, §10; proposal: one appeal per review]` Summary, abuse flag and suggested score, through
   the AI service with a mock. The Admin confirms or overrides. The affected
   user can appeal once; appeals appear in an Admin queue.
5. **Complaints.** `[Brief §7; proposal: using the existing cases module]` An "upheld" outcome on a case feeds the ranking penalty
   from V3-3 and the Top Rated badge.
6. **Badges.** `[Brief §10, marked Proposed there; proposal: scheduled job]` Completed-project milestones (1, 5, 10, 25), Fast Finisher,
   Top Rated, Monthly Top 10. Computed by a scheduled job from system data
   only; thresholds are settings. Users cannot edit counts.
7. **Leaderboards.** `[Brief §7, §10]` Monthly, per role (agents, solicitors, leads),
   respecting investor profile privacy (anonymous ID).
8. **Subscriber perks.** `[Brief §7, §10, marked Proposed there]` Early notification of new jobs and a featured
   profile, both behind settings.
9. **Dashboards.** Achievements `[Brief §5]` panel for every role: completed projects,
   badges, rank, ratings. Co-investor expected-versus-actual returns with
   forecasts labelled.

### Owner decisions needed

- Co-investor weights; badge thresholds and rewards; ROI formula (§15).
- Earlier open questions Q36–Q40 on reviews and Admin roles.

### Exit gate

- Fill test: offers exceeding the target fill top-down and never exceed it,
  including concurrent offers.
- A badge is removed when its condition stops holding (for example a
  complaint is upheld).
- Leaderboards never show an email, a phone number or a private investor's
  name.

---

## V3-6: Booked calls, contact-detail detection and AI drafting

**Goal:** the rest of the communication rules and the optional solicitor AI.

### Tasks

1. **Provider choice for calls.** `[Proposal; Brief §12 only asks for an estimate]` Short comparison and ADR (for example
   Daily, Twilio Video or LiveKit) covering cost, UK and EU data residency
   and no-recording defaults. Consumed through a service interface with a
   mock, like every other provider.
2. **Booking.** `[Brief §9]` Inside a project, one person requests a slot; the other
   accepts or proposes another time. No instant dialling. Phone numbers are
   never shown.
3. **Call window.** `[Brief §9; proposal: enforcing it when the join token is issued]` The join button is active from about 5 minutes before to
   15 minutes after the agreed time, enforced server-side when the join token
   is issued.
4. **Monthly limits.** `[Brief §9]` Per member, per tier, from settings. A call counts
   only if both people joined.
5. **No recording** `[Deviation: Brief §9 allows recording if both agree]` unless both agree; default is recording off and not
   offered at all until legal review (§14).
6. **Decision summary.** `[Brief §9; proposal: the prompt]` After a call marked as producing a decision, prompt
   the solicitor to post a written summary in the chat.
7. **Contact-detail detection.** `[Brief §9, marked Proposed there; proposal: logging]` Detect phone numbers and email addresses
   typed in chat and warn the sender before sending. Default: warn and log,
   do not block. Remove contact details from profiles.
8. **Chat rules check.** `[Brief §9; deviation: the brief says file types are unrestricted]` Confirm sent messages are not editable, attachment
   size cap is enforced, and decide the "file types unrestricted" point
   against the current upload allowlist and virus scan. Default: keep
   scanning; widen the allowlist rather than remove it.
9. **Push notifications.** `[Brief §9]` Web push for "you have a new message", with a
   link; replies happen in the app.
10. **AI drafting for solicitors.** `[Brief §2, §6; proposal: placeholder templates]` The solicitor picks a template, the AI
    fills it from project data and flags missing or inconsistent figures, the
    solicitor edits and approves, then it goes to e-signature. Each agreement
    records whether AI was used. Templates must come from a qualified
    solicitor; until then use clearly marked placeholders.

### Owner decisions needed

- Calls per month per tier (§15).
- Whether contact details are ever shown after signing; default: never.
  `[Deviation: Brief §9 says they may be shown after signing, if at all]`
- Who supplies the agreement templates.

### Exit gate

- Join is refused outside the window and over the monthly limit.
- A missed call does not reduce the allowance.
- Detection tests cover UK and international numbers, spaced-out digits and
  obfuscated emails, with an agreed false-positive rate.
- An AI-drafted agreement cannot reach e-signature without solicitor
  approval.

---

## V3-7: Hardening, legal gates and release checks

**Goal:** prove the new flows are safe and get the legal sign-offs the brief
lists before anything goes live.

### Tasks

All tasks in this phase are `[Proposal]`. Tasks 4 and 5 follow from Brief §7,
§9 and §14.

1. Extend the permission-matrix harness and RLS tests to every new table.
2. End-to-end browser journey for the whole v3.0 pipeline, on desktop and
   phone, with accessibility checks.
3. Rollback rehearsal for every new migration; update retention rules for
   proposals, proof-of-funds documents, call records and AI drafts.
4. Automated-decision safeguards: every automatic winner has an explanation,
   an Admin override and an appeal route, with a privacy-notice update.
5. Update terms: stay-on-platform clause and success fee (wording from the
   lawyer).
6. Bring `ARCHITECTURE.md`, `CONTEXT.md`, `PROJECT-STATUS.md`,
   `MANUAL_CHECKS.md` and `HUMAN_TASKS.md` in line with what was built.

### Legal items that block launch, not the build (brief §14)

The items are from Brief §14. The "kept off" column is a `[Proposal]`.

| Item                                         | Feature kept off until signed off     |
| -------------------------------------------- | ------------------------------------- |
| FCA rules on co-investment and promotions    | Co-investor offers, profit forecasts  |
| SRA referral-fee rules                       | 1% platform fee at settlement         |
| Solicitor conflict of interest               | One solicitor acting for all parties  |
| Automated decisions under UK data protection | Automatic winners without Admin check |
| Overseas co-investors                        | Worldwide co-investor registration    |
| Landlord protection (legal charge)           | Agreement templates                   |
| Non-circumvention wording                    | Terms update                          |
| Call recording                               | Recording stays unavailable           |

### Exit gate

- Full unit, database and browser suites pass.
- Every item in the table has a written sign-off or its feature flag is off.
- The owner's manual checks for V3-0 to V3-6 are done.

---

## Questions the brief asks the developer (§12)

- **KYC, e-signature and payment providers:** already chosen and built behind
  adapters — Sumsub, Dropbox Sign and Stripe. Recommend keeping them.
- **One solicitor profile, one workspace per project:** already modelled this
  way (one login, per-project access). V3-1 adds the member profile on top.
- **Admin-editable weights, thresholds and call limits:** the V3-0 settings
  store.
- **Cost and effort for booked calls and e-signature:** e-signature is built.
  Calls are V3-6 tasks 1–6; a real estimate needs the provider choice first.

---

## Progress

| Date       | Phase         | Done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Record           |
| ---------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 2026-12-07 | V3-0          | Tasks 4 to 6: platform settings, scoring engine, "How scoring works" page. Tasks 1 to 3 not started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ADR-091          |
| 2026-12-07 | V3-2          | Tasks 1 to 4 and the scores part of 9: rounds, scoring, live counts, shortlist. Tasks 5 to 8 not started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ADR-092          |
| 2026-12-14 | V3-2          | Tasks 5 to 7: asking price, valuation-gap alert and RICS offer (recorded), price agreement and publishing gate, future-vision report. Migration applied to dev; browser-checked at desktop width. Task 8 not started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | ADR-093          |
| 2026-12-14 | V3-0          | Tasks 1 and 2: brief moved to docs/business/ and named as source of truth; nine contradictions logged as OD-51 to OD-59. Task 3 waits for the owner (OD-59).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | ADR-094          |
| 2026-12-14 | V3-0          | Task 3: investor-buys routes return 404 whatever the flags; nav link removed; code and data kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | ADR-094          |
| 2026-12-14 | V3-1          | Tasks 1, 2, 3, 5, 7: public application, documents, fee schedule versions, Admin review, Solicitor subscription, existing Solicitors kept. Tasks 4, 6 not started.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ADR-095          |
| 2026-12-14 | V3-3          | Lead Investor competition: Lead-first visibility, sealed proposals with proof of funds (Admin queue), ranking once every proof is checked, 24 h offer with lapse to the next, Admin override, own breakdown and appeals, nomination retired for new projects, hourly job. Upheld-complaint penalty waits on OD-60.                                                                                                                                                                                                                                                                                                                                                                                                                        | ADR-097          |
| 2026-12-15 | V3-4 (part)   | Solicitor competition: eligible members invited (subscription, region, work type), sealed fixed-fee bids, fee + reviews with rotation tie-break, conflict by Lead or Agent, Admin exclude, override and appointment through the existing instruction, hourly job. 1% platform fee at settlement behind PLATFORM_FEE_ENABLED (OD-61). Fixed the subscription guard refusing Solicitors. Remaining V3-4: tasks 3-7, 9, 10.                                                                                                                                                                                                                                                                                                                  | ADR-098, ADR-099 |
| 2026-12-15 | V3-4 (part 2) | Solicitor chats with each project party (after appointment, Admin-authorised, never another project's Solicitor, read-only records after close); closed workspace readable by its Solicitor, actions ACTIVE-only; confirmed Solicitor fee shown in the agreement. Remaining V3-4: tasks 5, 7, 9, 10.                                                                                                                                                                                                                                                                                                                                                                                                                                      | ADR-100          |
| 2026-12-15 | V3-4 (part 3) | Four pair agreements beside the project agreement (parties per kind, checked by the database, one open per kind); the Agent's sales fee fixed in the project agreement (defaults to the mandate) and deducted before net profit at sale; bonus is the Agent's profit share. Remaining V3-4: tasks 7, 10.                                                                                                                                                                                                                                                                                                                                                                                                                                  | ADR-101          |
| 2026-12-15 | V3-4 (part 4) | Client-account view (source-of-funds checks, payments out, held balance; parties see their own lines) and the Solicitor dashboard cards. V3-4 complete; booked calls, reviews and badges come with V3-5/V3-6.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | ADR-102          |
| 2026-12-15 | V3-5 (part 1) | Co-Investor competition: sealed offers (amount + profit share, optional proof of funds), ranked by the scoring engine, filled top-down with a part-filled last offer; Admin proof checks and removal; direct Co-Investor pledges refused on competition-Lead projects.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | ADR-103          |
| 2026-12-15 | V3-5 (part 2) | Tasks 3 to 9: reviews for every project pair, requested at completion; AI review help (advice only) and one appeal per review; case outcome with the upheld-complaint penalty in all four competitions; badges from a daily job; public monthly leaderboards; subscriber perks behind settings (off); Achievements panel and Co-Investor expected versus actual. V3-5 complete.                                                                                                                                                                                                                                                                                                                                                           | ADR-104          |
| 2026-12-15 | V3-6          | All ten tasks. Booked calls inside a chat (request, propose, accept; join window checked when the link is issued; monthly limit per tier, a call counts only if both joined; no recording; decision summary) behind a provider interface with a mock, live provider open (OD-62). Contact-detail detection in chat (warn and log, never block). Chat rules checked. Web push for new messages with a mock sender (live sender needs VAPID keys). Agreement drafting for Solicitors with AI help: placeholder templates (OD-63), figure checks, Solicitor edits and approves, AI use recorded, database guard. ADR-105, ADR-106, ADR-107. Exit gate met in tests.                                                                          |
| 2026-12-15 | V3-7          | Tasks 1 to 6. Permission matrix for 29 v3.0 actions as all six roles, and every v3.0 table checked server-only; browser journey on desktop and phone with axe (result, appeal, Admin decision); all 18 v3.0 migrations rolled back and re-applied with an identical schema; retention rules for proposals, proof-of-funds documents, call records and drafts; "Your results" page with an appeal for every competition; privacy and terms drafts updated; status documents brought in line. Legal gates: every item now has its feature off in production or not in force (three new switches, ADR-109); none has a sign-off. **Exit gate not met:** the full browser suite has not completed and the owner's manual checks are not done. | ADR-108, ADR-109 |
| 2026-12-16 | V3-2          | Task 8: optional AI before/after pictures on the Agent report, watermarked "illustrative" in the pixels, from the daily AI budget; mock provider until OD-67. Migration applied to dev.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ADR-111          |
| 2026-12-14 | V3-1          | Tasks 4, 6 and the chat rule: applicant support chat with Admin, Solicitor profile with firm and published fees, new chats wait for Admin authorisation (held opening message). V3-1 complete.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ADR-095, ADR-096 |

Both migrations are applied to the development database (2026-12-14), not
to staging or production. The new screens were checked in a browser at
desktop width on 2026-12-14 (see `docs/V3-RESUME.md`).
