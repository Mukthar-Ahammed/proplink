# ADR-099: Solicitor competition with sealed fixed-fee bids

- **Status:** Accepted (2026-12-15); Interpreted rows await the owner's quick confirmation
- **Source:** Developer Brief v3.0 §4 step 8, §6 fee layer 2 (Confirmed); §7 selection (Interpreted); §7 rotation (Proposed); §15 full automation (Open)
- **Replaces:** the Lead Investor's choice of firm (ADR-086 S3) for projects whose Lead won the Lead competition (ADR-097)

## Context

The brief has eligible Solicitors confirm a fixed fee for each project; the
best fee plus reviews wins and rotation breaks ties. Until now the Lead
Investor chose a firm and an Admin instructed it (ADR-086 S3).

## Decision

- **Which projects:** those whose Lead was confirmed through the Lead
  competition, while live (open for investment, funded or in works), with no
  Solicitor and no Solicitor process started another way. Legacy projects
  keep the Lead's choice of firm.
- **Who bids:** an active Solicitor with an approved application, an approved
  firm and an active Solicitor subscription. Region: the project's region
  must be one they cover (unknown region: no filter). Work type (Proposed):
  refurbishment needs "Residential conveyancing"; development JV needs "Joint
  venture agreements". Experience: no minimum until the owner sets one.
- **Round** (`solicitor_competitions`): opens when the Lead confirms (or on
  the hourly job `/api/jobs/solicitor-competitions`), for
  `windows.solicitorHours` (48 h); extended when the window ends with no bids.
  Brought up to date lazily on every visit, like ADR-092 and ADR-097.
  Eligible Solicitors are told by email (`solicitor_bid_invite`).
- **Bid** (`solicitor_bids`): fixed fee, disbursements with a note, and a
  no-conflict confirmation. One per Solicitor per round; editable or
  withdrawable until close; sealed (others see a count). The database refuses
  bids outside the window, figures changed after close, and any delete.
- **Ranking:** `scoreCompetition("SOLICITOR")` with the Admin weights (fee
  60, reviews 40, placeholders). Fee = fixed fee + disbursements, lower wins.
  Tie-break (Proposed): the time the Solicitor was last appointed, never
  appointed first, so work rotates. Deterministic.
- **Conflict:** the Lead Investor or the Agent may raise one conflict about
  the bid ranked first. The Admin then excludes it (the next bid wins; with
  none left the round fails and a new one opens) or appoints with a reason.
- **Appointment** (§15 Open: full automation): an Admin with
  SOLICITOR_MANAGEMENT instructs the winner through the existing instruction;
  the Solicitor accepts in the app, which opens the project workspace. The
  database accepts an instruction that follows the round's winner (same
  Solicitor and firm, no conflict) without a further reason.
- **Override:** an Admin with PROJECT_OVERSIGHT may pick another standing bid
  with a reason, recorded on the scoring run (once per run).
- **Fee layer 2:** the appointed bid's fee and disbursements are the confirmed
  fee for the project (`confirmedSolicitorFee`).
- **Fix found on the way:** the subscription guard still refused Solicitor
  subscriptions (ADR-095). Migration 20261215020000 admits them.

## Consequences

- Owner to confirm (Interpreted): Solicitors bid per project; fee plus
  reviews decides; an Admin confirms the appointment.
- Rollback refuses once any round has appointed a Solicitor.
