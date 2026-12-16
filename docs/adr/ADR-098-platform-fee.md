# ADR-098: 1% platform fee on net profit, deducted at settlement

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §3 (platform income), §4 step 13, §6 (Confirmed); §14 legal check (Open)
- **Flag:** `PLATFORM_FEE_ENABLED` (default **false**)

## Context

The brief has PropLink earn 1% of a project's net profit, taken by the
Solicitor at settlement and shown in the agreement. §14 lists this fee as a
possible referral fee under SRA rules, to be checked by a lawyer before launch.
Until now settlement shared the whole net profit.

## Decision

- **Figure:** fee = floor(net profit × 100 / 10,000) pence; zero on a loss.
  Shares are worked out on net profit − fee. Worked example: sale £250,000,
  Landlord's agreed price £160,000, costs £35,000 → net £55,000, fee £550,
  £54,450 to share.
- **Record** (`project_platform_fees`): one row per project and sale, written
  by the project Solicitor inside the settlement transaction, before the
  ledger rows. The database checks the sale is confirmed, the net profit
  matches it, the fee matches the figure, and the recorder is the active
  project Solicitor. It refuses a fee once the ledger exists. Append-only;
  RLS on, no client access.
- **Ledger check:** `proplink_ledger_balance` now requires shares = net − fee.
- **Shown:** in the agreement (`Platform fee` term), the ledger panel and each
  party's statement.
- **Flag off by default:** the fee is applied only while
  `PLATFORM_FEE_ENABLED=true`. A project already settled keeps its figures.

## Consequences

- No money moves through PropLink: the Solicitor deducts the fee from sale
  proceeds outside the app; the app records and shows it.
- The owner switches the flag on after the §14 legal check (OD-61).
- Rollback refuses while any fee is recorded.
