# ADR-100: Solicitor chats and the read-only workspace

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §6 "Who can chat with the solicitor", §9 (Confirmed); §2 Solicitor accounts, §4 step 14 (Interpreted)

## Context

The brief lets each person on a project (Landlord, Agent, Lead Investor,
Co-Investor, Buyer) chat one-to-one with that project's Solicitor, only after
appointment and never with another project's Solicitor. When the project
closes, the chats and the workspace become read-only records. Until now a
closed appointment gave the Solicitor no access at all (ADR-047), and there
was no Solicitor chat.

## Decision

- **Chat pair** `SOLICITOR_PARTY` on PROJECT threads: participant A is the
  project's ACTIVE Solicitor, participant B a party of the project. The
  Buyer is the one whose offer on the project's resale listing was accepted.
  The database rule (migration 20261215030000) checks both sides, so a chat
  with another project's Solicitor, an outsider or another Solicitor is
  refused.
- **Opening:** a party asks from their project page ("Message the
  Solicitor"); the Solicitor asks from the workspace's list of people. Like
  every new chat it waits for Admin authorisation (ADR-096). Sending needs
  each paying side's subscription (the Solicitor's included).
- **Read-only record:** once the chat is closed, the project closes or the
  Solicitor's workspace closes, both sides can read it and neither can send.
  Neither side loses the history.
- **Workspace after completion:** an Admin still closes the appointment
  (`endSolicitor`). Automatic closing at settlement was rejected for two
  reasons. The database requires an Admin to close an appointment, and an
  unpaid fee invoice can only be paid while it is active. Once closed, the
  Solicitor reads the project, pledges, agreements, works, ledger and
  statements (read paths use `solicitorWorkspace`; finished appointments link
  to them). Every action stays limited to an ACTIVE appointment.
- **Fee layer 2:** the agreement view shows the appointed bid's fee and
  disbursements (ADR-099), which the database froze at close.

## Consequences

- Owner to confirm (Interpreted): an Admin closes the workspace after
  settlement and fees; the closed workspace stays readable to its Solicitor.
- Rollback refuses while Solicitor chats exist; the enum value stays.
