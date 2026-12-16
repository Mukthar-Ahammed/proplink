# ADR-087: Solicitor fees — the Lead Investor pays invoiced fees by card

**Status:** Accepted (owner decision OD-44, 2026-11-28). Card payments stay off
(`SOLICITOR_FEE_PAYMENTS_ENABLED=false`) until the owner's compliance sign-off
(H8.1) and the Stripe Connect set-up (H8.2).
**Date:** 2026-11-28
**Amends:** ADR-086 (the "solicitor fees stay outside PropLink" consequence),
OD-41 (last sentence), ADR-042 (Stripe was subscriptions only)
**Business source being changed:** Q19 ("subscriptions are the only in-app
payments"). The owner asked for an option to pay the solicitor in PropLink when
they are selected, with the Lead Investor paying and no split across investors,
following industry practice for when each payment is made.

## Context

In a UK property purchase the buyer pays their solicitor in stages:

| Stage              | What is paid                                                                                                 | Where it goes                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Instruction        | Engagement fee or money on account (small)                                                                   | The firm                                        |
| Searches           | Searches and other disbursements (costs the firm pays out)                                                   | The firm, billed as ordered                     |
| Exchange           | The deposit, usually 10% of the price (not a fee)                                                            | The firm's **client account**, by bank transfer |
| Completion         | Balance of the price, Stamp Duty, Land Registry fee and the rest of the legal fee (the completion statement) | The client account, cleared before completion   |
| Deal falls through | Abortive fees for work done, as the engagement letter says                                                   | The firm                                        |

Two rules shape what an app may take:

- **Client money must go into the firm's client account** (SRA Accounts Rules
  2019). Money paid before the firm has billed for the work, or for
  disbursements not yet incurred, is client money. A card payment settles to
  the firm's business (office) account, so only **amounts the firm has already
  invoiced** may be paid by card.
- **Deposits and completion money never go through a platform.** They are
  large bank transfers to the client account, and redirected bank details
  ("Friday fraud") are the commonest conveyancing scam. Buyers are told to
  confirm bank details by phone.

## Decision

1. **The Lead Investor pays every solicitor fee**, for the investors. Nothing
   is split. Paid fees reach all investors as `LEGAL_FEES` project costs.
2. **Invoiced fees can be paid by card in PropLink**: the engagement fee,
   searches and disbursements, and abortive fees (`SolicitorInvoiceKind`).
   The project's ACTIVE Solicitor issues the invoice (their own invoice
   number, a description and an amount); only the project's Lead Investor
   pays it.
3. **The money goes straight to the firm.** Each approved firm has its own
   Stripe Connect Express account (`solicitor_firms.payoutAccountId`), set up
   once through Stripe's hosted onboarding from the Solicitor's project page.
   The Checkout is a destination charge made `on_behalf_of` the firm, so the
   firm is the merchant and receives the whole amount. **PropLink takes no
   application fee** (OD-41: no referral fees). Stripe's processing fee is
   paid by the platform for now (OD-44 open point).
4. **Admin limits.** `solicitor_fee_settings` (single row): engagement fee at
   most £500 and any card payment at most £5,000 by default; the Admin changes
   them on `/admin/solicitors` (£10 to £5,000 and £10 to £25,000).
5. **Client money is tracked, never taken.** The Solicitor records the
   deposit or completion money due (`project_legal_payments`, amount and due
   date); the Lead Investor confirms they paid it to the client account. Every
   such screen and email carries the standard warning to confirm the bank
   details by phone using the SRA register. Bank details are refused in every
   note and invoice description (sort code, account number, IBAN patterns).
6. **Paid only by a verified webhook.** `startInvoiceCheckout` opens a
   30-minute Checkout; the invoice becomes `PAID` only when the signed
   `checkout.session.completed` event arrives (`processBillingWebhook`, same
   idempotent event table as subscriptions). In the same transaction the
   webhook records the `LEGAL_FEES` cost in the issuing Solicitor's name (when
   they still act on a live project). A payment PropLink cannot accept (the
   invoice was cancelled or already paid, or the amount differs) is refunded
   to the payer automatically after the commit. An unpaid invoice cannot be
   cancelled while its Checkout may still be open.
7. **Refunds** are Admin only (Solicitor management permission), in full, with
   a reason. The refund reverses the transfer, so the firm gives the money
   back, and the Admin voids the cost. The project cost guard was replaced to
   allow exactly that: a cost linked to a paid invoice can only be voided by
   a refund.
8. **Database-enforced.** Triggers on `solicitor_invoices` and
   `project_legal_payments` check who issues, pays, confirms, cancels and
   refunds, the limits, the allowed status moves and that nothing is
   rewritten or deleted. One live engagement fee per appointment; one open
   deposit and one open completion amount per project. RLS is on with no
   client grants (server access only).
9. **Never investment money.** Pledges and investment funds are untouched:
   `SYNDICATE_PAYMENTS_ENABLED` stays false and the project services still do
   not import a payment provider (the fees service lives in
   `src/services/solicitorFees/`).

## Consequences

- Constraint 1 in AGENTS.md changes: Stripe is used for subscriptions **and**
  for invoiced solicitor fees paid straight to the firm.
- The firm needs a Stripe account linked to PropLink's platform before card
  payments work. Until then, and while the flag is off, the panel tells the
  Lead Investor to pay the firm as its invoice says.
- Stripe sends Connect account updates to a separate endpoint; PropLink does
  not use it. It asks Stripe for the account status when the Solicitor comes
  back from onboarding.
- Not built yet: reminders before a tracked payment's due date, an invoice
  PDF upload, and Playwright coverage of the card flow (MANUAL_CHECKS lists
  the manual run through the mock checkout).

## To confirm with a solicitor or compliance adviser (H8.1)

- That card payments of invoiced fees may settle to the firm's office account
  (panel firms hold client money, so the exception for firms that hold none
  does not apply).
- Whether the engagement letter must mention card payment through PropLink.
- The default limits, and who bears Stripe's processing fee.
