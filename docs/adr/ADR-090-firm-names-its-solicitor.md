# ADR-090: The appointed firm names its own Solicitor

**Status:** Accepted (owner request, 2026-11-28; decision OD-48). Built.
**Date:** 2026-11-28
**Builds on:** ADR-086 (Solicitor firm panel, OD-41), ADR-047 (Solicitor
accounts), ADR-023 (invitation-link pattern), ADR-030 (MFA)

## Context

Under ADR-086 the Admin appoints a project Solicitor by typing one person's
name and work email. The Lead Investor chooses a **firm**, not a person, and
the Admin usually does not know who at the firm will act. In practice the
Admin had to email the firm, wait for a reply and then fill in the invitation
by hand. The owner asked for that step to go away.

In UK practice a client instructs a firm and the firm allocates a fee earner.

## Decision

The Admin appoints the **firm**; the firm names the person.

1. On the project's Solicitor tab the Admin picks an approved firm and clicks
   "Appoint firm and ask it to name the Solicitor". The Lead Investor's
   choice rule is unchanged (ADR-086 S3): the open choice of that firm with no
   Agent conflict, or a recorded reason.
2. PropLink emails the firm's **contact email on the panel** a single-use
   link, `/invite/firm#token=…`, valid for 7 days. Same pattern as ADR-023:
   256-bit token in the URL fragment, only its SHA-256 stored, constant-time
   comparison. A firm without a contact email can't be asked this way.
3. Whoever reads that inbox enters the fee earner's **name and own work
   email**. PropLink then calls the normal `inviteSolicitor`, in the name of
   the Admin who appointed the firm:
   - a new person gets the usual invitation link (ADR-047), sets a password,
     confirms no conflict and sets up MFA;
   - a person who already has a Solicitor account at that firm gets an
     in-app instruction (ADR-086 S2).
4. The request closes (`NOMINATED`, linked to the appointment). If the person
   can't be appointed (the email belongs to a non-Solicitor account, to
   another firm's Solicitor, or to an inactive account) the firm is told why
   in plain words and the request stays open so it can name someone else.
   Admin-only reasons (for example a changed Lead Investor choice) are never
   shown to the firm; it is told to contact PropLink.

The Admin can re-send (fresh link, new 7 days, to the firm's current contact
email) or withdraw (reason, audited). The original "invite a named
Solicitor" form stays as a fallback for when the Admin already knows who
will act.

**Rules kept:**

- One login per person, and never a shared inbox: the firm's contact email
  never becomes a login, and the page tells the firm to use one person's own
  address.
- One live Solicitor per project: while a request is open nobody else can be
  appointed (`inviteSolicitor` refuses), and the existing unique index on
  `project_solicitors` still decides any race.
- The firm link grants no account and no project access. The page shows only
  the firm name, project title and expiry. The Solicitor's own invitation
  link is never returned to the firm page, even in development.
- Only approved firms: checked when asking, re-sending and answering.

## Data

Migration `20261128010000_solicitor_firm_nominations` (additive, with
`rollback.sql`):

- `solicitor_nominations`: project, firm, `sentTo`, status
  (`PENDING`, `NOMINATED`, `WITHDRAWN`), `tokenHash` (unique), `expiresAt`,
  requester, `appointedDirectlyReason`, `nominatedAt` and `appointmentId`,
  withdrawal fields.
- Checks: `NOMINATED` has `nominatedAt` and `appointmentId`; `WITHDRAWN` has
  who, when and why.
- One open request per project (partial unique index).
- Guard trigger:
  - an Admin requests;
  - the firm must be approved and the project live;
  - project, firm, requester and reason never change;
  - a finished request never changes;
  - the linked appointment must be for the same project and firm;
  - only an Admin withdraws.
- No deletes; RLS on with no `anon`/`authenticated` grants (server-only).

## Code

- Service: `src/services/projects/solicitorNominations.ts`
  (`requestFirmNomination`, `resendFirmNomination`, `withdrawFirmNomination`,
  `openFirmNomination`, `inspectFirmNomination`, `nominateFirmSolicitor`).
  The answer is rate limited per IP (`solicitor_nomination`).
- `inviteSolicitor` gains `options.nominationId` and refuses while another
  request is open.
- Email: `sendSolicitorNominationEmail`.
- Pages: `/invite/firm` (bare AuthShell card, listed in `ChromeGate`); the
  Admin project Solicitor tab.
- Audit actions: `PROJECT_SOLICITOR_FIRM_ASKED`, `…_FIRM_REASKED`,
  `…_FIRM_WITHDRAWN`, `…_FIRM_NAMED`; the invitation itself is still audited
  as `PROJECT_SOLICITOR_INVITED`/`…_INSTRUCTED` with the `nominationId`.
- Tests: `tests/unit/solicitor-nominations.test.ts`.

## Consequences

- The Admin's job is "appoint the chosen firm"; no back-and-forth email.
- The firm's contact email must be right. The Admin sees where the link went
  and can re-send after correcting it on the panel.
- Anyone with access to the firm's contact inbox can name the Solicitor. That
  matches who would allocate the work at the firm, and the named person still
  has to accept, confirm no conflict and pass MFA before seeing anything.

## Alternatives considered

- **A firm-manager login** that assigns projects to its solicitors. Rejected
  for now: a new role, portal, permissions and MFA, and it gives firm staff
  access that OD-41 ("no access for colleagues") rules out.
- **The Lead Investor enters the contact.** Rejected: investors usually don't
  know who at the firm will act.
