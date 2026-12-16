# ADR-101: Agreement types and the Agent's pay

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §4 step 10, §6 (Confirmed); §8 Agent pay (Confirmed); the default sales-fee source and the bonus as a profit share are Proposed

## Context

The brief names four agreements signed by e-signature: Landlord–Agent,
Landlord–Investor, Agent–Investor and Lead Investor–Co-Investor. It also pays
the Agent a sales fee from the sale and a profit bonus, both fixed in the
agreement and paid at settlement. Until now the app had a single project
agreement (all parties, profit shares). The Agent's sales fee existed only in
the mandate and proposal, and settlement never deducted it.

## Decision

- **Kinds** (`AgreementKind`, migration 20261215040000):
  - `PROJECT` is the existing agreement. Settlement still reads its signed
    profit shares, and only it carries shares, the sales fee, the platform
    fee and the Solicitor's fee.
  - `LANDLORD_AGENT`, `LANDLORD_INVESTOR`, `AGENT_INVESTOR` and
    `INVESTOR_CO_INVESTOR` are pair agreements with zero shares.
- **Parties per kind:** the Solicitor prepares each kind, and the app names
  the parties. Investor kinds take every live pledge; the Lead–Co-Investor
  agreement needs the Lead's pledge and at least one other. The database
  checks the parties of each kind on send.
- **One open per kind:** one DRAFT or SENT agreement of each kind at a time,
  so the kinds can run side by side. Re-issue keeps the kind and the fee.
- **Agent's sales fee:** a percentage (basis points) or a fixed sum, in the
  project agreement only. It defaults to the mandate the Landlord and the
  Agent signed; the Solicitor may write a different agreed figure. The
  database freezes it once the agreement is sent.
- **Agent's bonus:** the Agent's existing party share in the project
  agreement, so no new field.
- **Settlement:** `recordSale` stores `agentFeeGBP`: a percentage of the sale
  price rounded down to the penny, or the fixed sum.
  - Net profit = sale − the Landlord's agreed price − costs − the sales fee.
    The 1% platform fee (ADR-098) then comes off net profit, as in §4 step 13.
  - A trigger requires the stored fee to equal the latest signed project
    agreement's, and it never changes. The ledger panel and statements show
    the fee.
- **Signed copies:** each kind downloads like the project agreement.

## Consequences

- Each pair agreement gets the same e-signature, expiry, re-issue and void
  handling.
- A project with no signed project agreement records a zero sales fee, so
  existing data is unaffected.
- The rollback refuses while any non-PROJECT agreement, sales fee or sale fee
  exists.
