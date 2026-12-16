# Retention schedule

Phase 7 Task 4 (ADR-065). **Defaults pending the owner's and a lawyer's
confirmation (OD-26).** Q42: follow UK data protection law and GDPR; a
Solicitor's account is closed when the project completes and its records
are kept read-only.

| Data                                                     | Kept for                                                                   | How                                                                      |
| -------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Account and profile                                      | While the account is open; erased on request unless a legal hold applies   | `eraseMember` (pseudonymise; holds checked)                              |
| KYC outcomes and provider references                     | 5 years after the relationship ends (Money Laundering Regulations 2017)    | Kept through erasure; reviewed, never auto-deleted                       |
| Signed agreements, distribution ledger, sale records     | 6 years after the project is sold or closed (financial records)            | Append-only; counted "due for review" by the retention job after 6 years |
| Mandates, projects, pledges, costs, decisions            | 6 years after the project ends                                             | As above                                                                 |
| Chat messages                                            | While either party's account is open; erased members show as "Erased User" | Kept (other people's records); review with legal (OD-26)                 |
| Private documents (Landlord, KYC exceptions, agreements) | With the record they belong to                                             | Private bucket, signed links only                                        |
| Audit log                                                | 6 years                                                                    | Kept through erasure (security and legal record)                         |
| Cases, notes, evidence, data requests                    | 6 years after closure                                                      | Append-only                                                              |
| Reviews                                                  | While published; hidden ones kept for disputes                             | Never deleted                                                            |
| Security event counts (aggregates)                       | 90 days                                                                    | Deleted daily by the retention job                                       |
| Request rate-limit windows                               | 2 days                                                                     | Deleted daily                                                            |
| Saved-search alert queue                                 | 90 days                                                                    | Deleted daily                                                            |
| Expired MFA recovery sessions                            | Until expiry                                                               | Deleted daily                                                            |
| Verification tokens                                      | Until expiry, or 7 days after use                                          | Deleted daily                                                            |
| Notification delivery log                                | 1 year                                                                     | Deleted daily                                                            |
| Closed Solicitor accounts                                | Read-only for the project's retention period                               | Phase 4 (ADR-047)                                                        |

## Brief v3.0 additions (V3-7, ADR-108)

Defaults pending the owner's and a lawyer's confirmation (OD-64).

| Data                                                                                                         | Kept for                                                      | How                                                                        |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Proposals, bids and offers (Agent, Lead Investor, Solicitor, Co-Investor) and their scoring runs and appeals | 6 years after the project ends, with the project              | Append-only; evidence for appeals and disputes                             |
| Proof-of-funds document of the chosen Lead or an accepted Co-Investor                                        | 6 years after the project ends                                | Private bucket, signed links, Admins with the verification permission only |
| Proof-of-funds documents of people who were not chosen                                                       | Reviewed for deletion 90 days after the decision              | Counted "due for review" daily; a person deletes, never the job            |
| Call records (times, who joined, whether a decision was made; never audio or video)                          | Reviewed after 1 year                                         | Counted "due for review"; the summary stays in the chat as a message       |
| Contact-detail flags on messages                                                                             | With the chat                                                 | Kept for Admin review                                                      |
| Agreement drafts: approved                                                                                   | With the agreement (6 years)                                  | Fixed once approved                                                        |
| Agreement drafts: discarded                                                                                  | Reviewed for deletion after 90 days                           | Counted "due for review"                                                   |
| Text sent to the AI provider for drafting or review help                                                     | Not stored by PropLink beyond the draft or advice it produced | Names are never sent; the provider's own retention applies (OD-64)         |
| Web-push device subscriptions                                                                                | Until switched off, or 180 days without a notification        | Deleted daily by the retention job                                         |
| Solicitor applications and documents                                                                         | 6 years after the decision                                    | Kept with the firm record                                                  |
| Platform settings versions                                                                                   | Kept                                                          | Needed to explain past scores                                              |

The retention job (`GET /api/jobs/retention`, Vercel Cron 03:30 UTC, Bearer
`CRON_SECRET`) only deletes the short-lived rows above. Anything legal or
financial is counted for a person to review; nothing under a legal hold is
deleted automatically. Server logs and Sentry follow their own retention
settings (deployment task, H7.5).
