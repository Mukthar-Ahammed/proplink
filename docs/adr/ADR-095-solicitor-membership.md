# ADR-095: Solicitors apply, publish a fixed fee schedule and are approved by an Admin

**Status:** Accepted for build (Developer Brief v3.0 §2, §3, §6: Confirmed)
**Date:** 2026-12-14
**Amends:** ADR-047 and ADR-086 (Solicitors only Admin-created), the
`self_register` row of the permission matrix
**Plan:** `docs/BRIEF-V3-PHASE-PLAN.md`, phase V3-1, tasks 1, 2, 3, 5 and 7
**Migration:** `20261214010000_solicitor_membership`

## Decision

1. **Public application.** "Solicitor" is a fourth option on `/register`.
   The account has the SOLICITOR role (mandatory second factor, ADR-030) but
   no project access: projects open only through an appointment (ADR-086).
   The database sign-up check now admits SOLICITOR; Agent, Admin and
   Advertiser stay invite-only.
2. **Application** (`solicitor_applications`, one per account): firm name,
   SRA firm number, the solicitor's SRA number, office, regions (fixed UK
   list), experience, work types, insurer, cover and renewal date. Statuses
   DRAFT → SUBMITTED → CHANGES_REQUESTED / APPROVED / REJECTED. Sending needs
   every field, unexpired insurance, the SRA authorisation and insurance
   certificate, and a fee schedule.
3. **Documents** (`solicitor_application_documents`) go through the secure
   upload pipeline (scanned, private, 5-minute links) and are attached by file
   id. Never deleted, only hidden. An Admin may add a document the applicant
   could only email (Brief §6), marked as added by an Admin. Each Admin view
   of a document is audited.
4. **Fee schedule layer 1** (`solicitor_fee_schedules` + items): fixed fees
   and disbursements, at least one fixed fee. Every change is a new dated
   version; a submitted version's lines never change (trigger). Approving
   the application approves its newest version and closes older unreviewed
   ones. After approval a change waits for the Admin; the previous version
   stays published.
5. **Admin review** at `/admin/solicitor-applications` (solicitor management
   permission): approve, ask for changes (note required) or refuse (note
   required); emails "received", "approved", "changes needed", "refused".
   Approval links the account to the panel firm with the same SRA number, or
   adds the firm to the panel (unchecked, then checked by the same Admin, as
   the ADR-086 guard requires). A firm on the panel that is suspended blocks
   approval.
6. **Subscription.** `SOLICITOR` joins the subscription audiences; checkout
   is refused until the Solicitor is approved. The price is the Admin's
   (open, Brief §13).
7. **Existing Solicitors** appointed before this change keep their standing
   (treated as approved) and are asked to add their details and fee schedule.

## Security

RLS on and all privileges revoked on the four tables; decisions only by an
active Admin (trigger); applications and schedules never deleted; documents
must be the applicant's own clean upload or an Admin's; every mutation is
rate-limited and audited.

## Tests

`tests/unit/solicitor-membership.test.ts`,
`tests/integration/solicitor-membership-db.test.ts`, updated permission
matrix and sign-up tests; browser check on 2026-12-14 (register option →
application → documents → fees → send → Admin approve → billing).

## Not yet built (V3-1)

Support chat with Admin for applicants (task 4), the Solicitor profile with
firm details and published fees (task 6).
