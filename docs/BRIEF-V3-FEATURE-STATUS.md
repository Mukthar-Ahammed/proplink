# Developer Brief v3.0 — feature status

Source: `docs/business/PropLink_UK_Developer_Brief_v3.0.pdf`. Updated 2026-12-15.

**Brief status** (from the brief's status key)

| Status      | Meaning                               | What we do                          |
| ----------- | ------------------------------------- | ----------------------------------- |
| Confirmed   | Decided by the owner                  | Build as written                    |
| Interpreted | Our reading of brief wording          | Build; owner confirms (list below)  |
| Proposed    | Suggested default so work can proceed | Build the default; owner may change |
| Open        | Undecided                             | Do not build                        |

Sections 3, 5, 6, 8, 10 and 11 have no status labels; their requirements are treated as Confirmed.

**App status:** ✅ Built · 🟡 Partly built · ⬜ Not built

---

## 1. Workflow (brief §4)

| #   | Step                                                                           | Brief       | App                                 |
| --- | ------------------------------------------------------------------------------ | ----------- | ----------------------------------- |
| 1   | Landlord (KYC) lists privately; drafts; AI writing help; Admin review          | Confirmed   | ✅                                  |
| 2   | Agents compete 24–48 h; score out of 100; shortlist 3; Landlord chooses        | Interpreted | ✅                                  |
| 3   | Agent visit, valuation with comparables; Landlord agrees the price             | Confirmed   | ✅                                  |
| 4   | Gap over 10% alerts Admin; RICS valuation offered                              | Proposed    | ✅                                  |
| 5   | Future vision: budget, finish date, forecast with comparables; versions locked | Confirmed   | ✅                                  |
| 5a  | Optional AI before/after images, labelled illustrative                         | Confirmed   | ✅ (ADR-111; mock only until OD-67) |
| 6   | Only Lead Investors see the project first; details hidden until KYC            | Confirmed   | ✅                                  |
| 7   | Sealed Lead proposals with proof of funds; automatic winner; 24 h to confirm   | Confirmed   | ✅                                  |
| 8   | Solicitors bid a fixed fee; fee + reviews wins; rotation breaks ties           | Interpreted | ✅                                  |
| 9   | Co-Investor offers (amount + profit share); AI ranks; fills target top-down    | Confirmed   | ✅                                  |
| 10  | Agreements by e-signature (four pairs); funds in solicitor client account      | Confirmed   | ✅                                  |
| 11  | Refurbishment: Lead in charge; solicitor tracks funds and approves changes     | Confirmed   | ✅                                  |
| 12  | Agent sells; all offers and the sale logged; buyers register with email        | Confirmed   | 🟡                                  |
| 13  | Settlement: costs, agent fee, 1% platform fee, Landlord's price, profit split  | Confirmed   | ✅                                  |
| 14  | Everyone gives feedback; workspace closes read-only                            | Confirmed   | 🟡                                  |

## 2. Solicitor (brief §2, §6)

| Feature                                                                   | Brief       | App |
| ------------------------------------------------------------------------- | ----------- | --- |
| Registered member: applies in app, uploads firm documents, Admin approves | Confirmed   | ✅  |
| Documents only in app; email for notifications only                       | Confirmed   | ✅  |
| Fee layer 1: published fixed fee schedule, checked before approval        | Confirmed   | ✅  |
| Fee layer 2: project fee + disbursements fixed in the agreement           | Confirmed   | ✅  |
| Pays a subscription                                                       | Confirmed   | ✅  |
| One profile, one workspace per project, read-only after completion        | Interpreted | ✅  |
| Central money hub; deducts 1% of net profit                               | Confirmed   | 🟡  |
| One-to-one chat with each project party; support chat with Admin          | Confirmed   | ✅  |
| Optional AI drafting; solicitor approves; AI use recorded                 | Confirmed   | ✅  |
| Client-account view: funds in and out, source-of-funds checks             | Confirmed   | ✅  |
| Ledger corrections approved by Admin                                      | Confirmed   | ✅  |
| Profile shows firm details and published fees                             | Confirmed   | ✅  |

## 3. Accounts and money (brief §2, §3, §8)

| Feature                                                              | Brief     | App |
| -------------------------------------------------------------------- | --------- | --- |
| Agents by invitation only; Companies House check                     | Confirmed | ✅  |
| Role enforced on the server                                          | Confirmed | ✅  |
| Subscriptions for Agent, Lead, Co-Investor, Solicitor                | Confirmed | ✅  |
| Buyers need an email only                                            | Confirmed | 🟡  |
| Refurbishment-only; investors fund works; retire investor-buys flows | Confirmed | ✅  |
| No investment money through PropLink                                 | Confirmed | ✅  |
| Proof of funds: upload, Admin check                                  | Confirmed | ✅  |
| Investor cancellation payment set in the agreement                   | Confirmed | ✅  |
| Platform income: subscriptions + 1% + advertising                    | Confirmed | 🟡  |

## 4. Competition and scoring (brief §7)

| Feature                                                                      | Brief     | App |
| ---------------------------------------------------------------------------- | --------- | --- |
| Published formulas; weights as Admin settings                                | Confirmed | ✅  |
| Explainable, logged, Admin override and appeal                               | Confirmed | ✅  |
| Agent weights 30/30/25/15; Lead weights 35/25/25/15                          | Proposed  | ✅  |
| Investor priority: offer first, reviews second; upheld complaints rank lower | Confirmed | ✅  |
| Live counts, rankings among peers                                            | Confirmed | 🟡  |

## 5. Communication (brief §9)

| Feature                                                                    | Brief     | App |
| -------------------------------------------------------------------------- | --------- | --- |
| One-to-one chat; subscription and Admin authorisation                      | Confirmed | ✅  |
| Limits: message length, file size, rate limits; no editing                 | Proposed  | ✅  |
| File types unrestricted                                                    | Proposed  | ✅  |
| New-message email or push with a link                                      | Confirmed | 🟡  |
| Booked calls: request/accept, join window, monthly limit, no phone numbers | Confirmed | 🟡  |
| Recording only if both agree; solicitor posts decision summary             | Confirmed | 🟡  |
| Detect phone numbers and emails typed in chat; warn                        | Proposed  | ✅  |
| Stay-on-platform terms                                                     | Confirmed | 🟡  |

## 6. Profiles, reviews, badges (brief §10)

| Feature                                                             | Brief     | App |
| ------------------------------------------------------------------- | --------- | --- |
| LinkedIn-style profiles; private investor profile with anonymous ID | Confirmed | ✅  |
| Feedback requested automatically at completion; full rating matrix  | Confirmed | ✅  |
| AI review summary, abuse flag, suggested score; Admin; appeal       | Confirmed | ✅  |
| Verified badge                                                      | Confirmed | ✅  |
| Completed-project milestones                                        | Proposed  | ✅  |
| Fast Finisher                                                       | Proposed  | ✅  |
| Top Rated                                                           | Proposed  | ✅  |
| Monthly Top 10 leaderboards                                         | Proposed  | ✅  |
| Subscriber perks: early job notice, featured profile                | Proposed  | ✅  |

## 7. Dashboards, Admin, documents (brief §5, §11)

| Feature                                                                  | Brief     | App |
| ------------------------------------------------------------------------ | --------- | --- |
| Achievements on every dashboard                                          | Confirmed | ✅  |
| Role dashboard items (earnings, statements, expected vs actual)          | Confirmed | 🟡  |
| Admin queues incl. solicitor applications and proof of funds             | Confirmed | 🟡  |
| Admin audit log page and reports                                         | Confirmed | 🟡  |
| Encrypted storage; access-checked links                                  | Confirmed | ✅  |
| Audit log of uploads, views, approvals, downloads                        | Confirmed | 🟡  |
| GDPR retention and deletion                                              | Confirmed | ✅  |
| Advertising: form, placement choice, Admin approval, no ads in key steps | Confirmed | ✅  |

---

## Owner to confirm (Interpreted)

Built as read; a quick yes or no is enough.

1. **Agent selection:** Landlord shortlists up to 3 and chooses, guided by score (not automatic).
2. **Solicitor selection:** eligible solicitors bid a fixed fee; best fee + reviews wins automatically; ties go to the least recently appointed.
3. **Solicitor accounts:** one member profile; a workspace per project opened by Admin on appointment, read-only after completion.

## Open — not built

| Item                                                         | Brief   |
| ------------------------------------------------------------ | ------- |
| Subscription amounts, yearly discount, trial, non-renewal    | §13     |
| What happens to open chats when a subscription lapses        | §13     |
| Legal checks: FCA, referral fee, conflicts, overseas, charge | §14     |
| Agent selection fully automatic instead                      | §15     |
| Who pays the solicitor; fully automatic appointment          | §15     |
| Who decides a complaint is valid                             | §7, §15 |
| Final gap threshold; who pays for the RICS valuation         | §15     |
| Final scoring weights (Solicitor and Co-Investor: to be set) | §7, §15 |
| Badge thresholds and rewards                                 | §15     |
| Booked calls per month per tier                              | §15     |
| ROI formula                                                  | §10     |

Where a mechanism is needed to run the app (prices, weights, limits, thresholds), it is built as an Admin setting with a placeholder; the value itself stays open.
