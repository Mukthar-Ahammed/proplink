# Brief v3.0 legal gates

V3-7 (ADR-108). Brief §14 lists checks a lawyer must make before launch. The
phase plan's rule: each item needs a written sign-off, or its feature stays
off. **State on 2026-12-15: no item has a written sign-off.**

| #   | Legal item                                   | Feature                                  | How it is held back today                                                                                                                                                             | Gate met?          |
| --- | -------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | FCA rules on co-investment and promotions    | Co-Investor offers, profit forecasts     | `CO_INVESTOR_OFFERS_ENABLED` is off in production (ADR-109); no money moves (`SYNDICATE_PAYMENTS_ENABLED=false`); return figures on public pages need `FINANCIAL_PROMOTIONS_REVIEWED` | Yes (off)          |
| 2   | SRA referral-fee rules                       | 1% platform fee at settlement            | `PLATFORM_FEE_ENABLED=false` (ADR-098, OD-61)                                                                                                                                         | Yes (off)          |
| 3   | Solicitor conflict of interest               | One Solicitor acting for all parties     | `SOLICITOR_COMPETITION_ENABLED` is off in production (ADR-109). Direct appointment by an Admin (ADR-086, with conflict confirmation) is older and has no switch                       | Yes (off)          |
| 4   | Automated decisions under UK data protection | Automatic winners without an Admin check | `LEAD_COMPETITION_ENABLED` and `CO_INVESTOR_OFFERS_ENABLED` are off in production (ADR-109). Explanation, Admin control and appeal exist for every competition (ADR-108)              | Yes (off)          |
| 5   | Overseas co-investors                        | Worldwide co-investor registration       | Held back by `CO_INVESTOR_OFFERS_ENABLED` (ADR-109); the app holds no country of residence, so there is no separate limit                                                             | Yes (off)          |
| 6   | Landlord protection (legal charge)           | Agreement templates                      | Templates are placeholders; a draft cannot be approved until the Solicitor replaces the wording (ADR-106, OD-63)                                                                      | Partly             |
| 7   | Non-circumvention wording                    | Terms update                             | Draft terms page says the clause is not yet in force (OD-65)                                                                                                                          | Yes (not in force) |
| 8   | Call recording                               | Recording                                | Not built; production has `CALLS_PROVIDER=disabled` (ADR-105, OD-62)                                                                                                                  | Yes (off)          |

## What the owner needs to do

- Send items 1 to 7 to the lawyer (`FCA-REVIEW-HANDOFF.md` covers item 1).
- When a sign-off arrives, set that item's switch to `true` in production
  (ADR-109). Left unset, the switches are on in development and off in
  production.
- Record each sign-off here with the date and who gave it.

The whole site is also still behind the launch tasks in `HUMAN_TASKS.md`
(H6.x): nothing here is live to the public.
