# ADR-102: The client-account view and the Solicitor dashboard

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §6 "Client-account view: funds in and out, source-of-funds checks", §5 Solicitor dashboard, §8 (Confirmed)

## Context

The brief makes the Solicitor the central money hub. Funds are held in the
firm's regulated client account, and a full source-of-funds check comes
before money is accepted. The Solicitor's dashboard must show funds received
and paid. The app already recorded funds received per pledge (ADR-049), but
it had no source-of-funds record, no record of payments out, and no
per-project summary.

## Decision

- **Tracking only.** No money moves through PropLink. The Solicitor records
  what happened in their client account.
- **Source-of-funds check** (`project_source_of_funds_checks`, migration
  20261215050000):
  - One result per pledge: in progress, passed or failed (a failure needs a
    reason).
  - Append-only, and the latest result counts.
- **Payments out** (`project_client_payments`):
  - Each payment has a kind: capital returned, profit share, Landlord's
    price, Agent's fee, works, Solicitor's fee, platform fee or other.
  - The payee is either a party of the project, checked by the database, or
    a named outsider such as a contractor or PropLink.
  - Payments are voided once with a reason, never edited or deleted.
- **Who records:** only the project's ACTIVE Solicitor, checked by the
  database. The Solicitor (also after the workspace closes) and Admin read
  the whole account.
- **Totals:** received is the sum of the latest funds status per pledge;
  paid out is the sum of payments not voided; held is the difference.
- **Flag, not block:** money recorded as received before the check passed is
  flagged. The check is the firm's regulated duty, so the app shows the gap
  and does not refuse the record.
- **Parties:** each sees only their own check result and the payments made to
  them, on their project page.
- **Dashboard:** one card per ACTIVE project shows:
  - status
  - parties and their KYC status
  - agreements out for signature, with signed counts
  - money held, and any money received before the check passed
  - the settlement stage
  - ledger corrections awaiting Admin
  - unread Solicitor chat messages

  The existing sections keep invitations to bid, instructions and finished
  appointments.

## Consequences

- The brief's dashboard items still missing are booked calls, reviews and
  badges. They arrive with V3-5 and V3-6.
- The rollback refuses while any record exists.
