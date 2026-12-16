# ADR-086: The approved Solicitor firm panel

**Status:** Accepted (owner decision OD-41, 2026-11-27). Phases S1, S2 and
S3 built.
**Date:** 2026-11-27
**Builds on:** ADR-047 (project-scoped Solicitor accounts), ADR-030 (MFA),
OD-31 (Admin closes the account)

## Context

The client asked:

- who picks the Solicitor;
- how many Solicitors there are;
- how the Solicitor is paid.

Under ADR-047 the Admin typed a free-text firm name and an email for each
project, and nothing checked that the firm was real and regulated. Each
login also served one project only, so a firm handling five projects needed
five email addresses and five MFA set-ups.

The Solicitor holds the investors' money and writes their agreement. The
owner chose the industry-standard answer (OD-41):

- The investors whose money is at risk instruct the lawyer, through the
  Lead Investor.
- The Agent earns from the deal, so they don't pick the firm. A
  promoter-recommended solicitor is a known UK property-fraud warning sign,
  and referral payments must be disclosed.
- PropLink keeps a neutral, checked panel and takes no referral fees from
  it.

## Decision

The work is split into three phases.

### Phase S1: the panel (built)

**Data:** migration `20261127000000_solicitor_firms` (additive, with
rollback).

- **`solicitor_firms`** holds:
  - name, SRA number (4–8 digits, unique), office address and contact email;
  - status: `PENDING`, `APPROVED`, `SUSPENDED` or `REMOVED`;
  - the check (who, when and a note);
  - the professional indemnity insurance renewal date;
  - the reason for suspending or removing.
- **Check constraints:**
  - An APPROVED firm has an SRA number and a recorded check.
  - A SUSPENDED or REMOVED firm has a reason, who changed it and when.
- **Guard trigger:**
  - Only an Admin adds a firm, and it starts PENDING.
  - Allowed status changes:
    - PENDING → APPROVED or REMOVED;
    - APPROVED → PENDING, SUSPENDED or REMOVED;
    - SUSPENDED → APPROVED or REMOVED.
  - A REMOVED firm never changes.
  - A changed SRA number needs the firm to be PENDING again.
  - Approving or reinstating records a new check.
  - Every checker and status changer must be an Admin.
  - A firm with an INVITED or ACTIVE appointment cannot be removed.
- Firms are never deleted. The table is server-only (RLS on, no grants).
- **`project_solicitors.firmId`** (NOT NULL, foreign key) links each
  appointment to its firm. Existing appointments were linked to firm
  records created from their free-text names. Those firms start PENDING, so
  a firm must be checked before it gets another appointment. Running
  projects are not interrupted.
- **The appointment guard is replaced:**
  - A new appointment must name an APPROVED firm.
  - The database copies the firm's name into `firm`.
  - An appointment never moves firm.
  - An invitation can be accepted (INVITED → ACTIVE) only while the firm is
    APPROVED. Accepting creates the account, so an unapproved firm also
    stops account creation.

**Service:** `src/services/projects/solicitorFirms.ts`.

- Every change needs an Admin holding `SOLICITOR_MANAGEMENT`. This is
  checked in the service as well as in the actions.
- The operations are:
  - `createFirm` and `updateFirm`. Changing an approved firm's SRA number
    sends it back to PENDING; a suspended firm's SRA number can't change.
  - `approveFirm`: needs the SRA number on file, the "I checked the SRA
    register" confirmation and a note. It also reinstates a suspended firm.
  - `suspendFirm` and `removeFirm`: need a reason. Removing is refused
    while the firm has a live appointment.
- Updates are optimistic, with a "reload and try again" message.
- Every change is audited (`SOLICITOR_FIRM_*`).
- `approvedFirms`, `firmIsApproved` and `firmAttention` support the
  appointment flow and the KPIs.
- **Effect on `solicitors.ts` (ADR-047):**
  - `inviteSolicitor` takes `firmId` and refuses a firm that isn't
    approved.
  - Re-sending is refused while the firm isn't approved.
  - Inspecting or accepting a suspended firm's invitation returns the new
    `firm` problem ("approval is on hold").

**Admin:**

- `/admin/solicitors` lists firms with a filter, live-project counts,
  "live project needs a decision" and insurance-renewal flags, plus the add
  form.
- `/admin/solicitors/[id]` shows the SRA check (with a link to the
  register), details, appointments, and suspend or remove.
- The routes need `SOLICITOR_MANAGEMENT`. The sidebar gains "Solicitor
  panel".
- The project's Solicitor tab now picks from approved firms. With none, it
  links to the panel.
- KPIs add "Solicitor firms to check", noting unapproved firms on a live
  project and insurance renewing within 30 days.

**Suspension never cuts anyone off automatically.** A Solicitor already
working keeps access. The firm page lists each live project for an Admin to
decide: keep the Solicitor while the firm is re-checked, or close the
appointment and appoint from another firm. Cutting off the person holding
investors' money mid-deal could strand funds.

### Phase S2: one login per person, across projects (built)

**Data:** migration `20261127010000_solicitor_multi_project`, with a
rollback that refuses while any login holds more than one appointment.

- The one-project-per-login unique index is replaced by a plain index.
  `project_solicitors_one_per_project` (one live Solicitor per project)
  stays.
- **An instruction** is an INVITED appointment that already names an
  existing Solicitor profile and has no link (`tokenHash` NULL). A new
  person's invitation always has a link, and an instruction never does
  (check constraint). The profile trigger only ever claims rows with no
  profile, so an instruction can't be turned into a new account.
- **A person works for one firm.** There is no new profile column: the
  firm comes from the person's appointments. The guard checks it, under a
  lock on the profile, when an instruction is created and when any
  appointment becomes ACTIVE. An instruction must name an active
  SOLICITOR profile.
- **Endings:** the instructed person may decline their own instruction
  (REVOKED, ended by themselves). Every other ending is still by an Admin.
- **RLS:** `proplink_is_project_solicitor(project)` (SECURITY DEFINER, ACTIVE
  appointment on that project, active SOLICITOR profile) replaces
  `proplink_solicitor_project()` in all 13 Solicitor read policies. The old
  function is dropped.

**Service:**

- `solicitorAccess.ts`: `isProjectSolicitor(viewer, projectId)` matches the
  exact project, and `solicitorProjectIds` lists all of them. The
  agreements and works checks use the per-project test.
- `inviteSolicitor` looks the email up:
  - **No account:** the invitation link, as before.
  - **An active Solicitor account at the same firm:** an in-app
    instruction, with an email and no link (`PROJECT_SOLICITOR_INSTRUCTED`).
  - **Any other account, an inactive Solicitor, or a Solicitor from
    another firm:** refused.
- Re-sending an instruction gives it a new expiry and sends a reminder.
- `respondToInstruction`:
  - Only the instructed account can answer, while the instruction is
    pending and unexpired.
  - Accepting needs the firm to be approved.
  - Declining needs a reason, such as a conflict of interest.
  - Both are audited.
- `listMyAppointments` and `getSolicitorProject(viewer, projectId)`.
- Erasure is refused while the person has an ACTIVE appointment or a
  pending instruction.

**Portal:**

- `/solicitor` lists new instructions (accept or decline), the person's
  projects and their finished appointments.
- `/solicitor/projects/[id]` is the former single-project page and returns
  "not found" unless the viewer is ACTIVE on that project. Notification
  links already pointed there (`PROJECT_PATH.solicitor`).
- On the Admin side, the project's Solicitor tab marks instructions as
  "existing account: accepts in the app".

Ending an appointment ends access to that project only; the login stays
for future instructions. Colleagues at the firm never see each other's
projects. OD-43 keeps it to one person per project.

### Phase S3: Lead Investor chooses, Admin appoints (built)

**Data:** migration `20261127020000_solicitor_selection` (additive, with
rollback).

- **`solicitor_selections`** holds one choice per row:
  - the firm and the Lead Investor's declaration (`leadHasLink`, plus a
    note when there is a link) and an optional note;
  - the Agent's single answer (`NO_LINK`, or `CONFLICT` with an
    explanation);
  - the decision: `PROPOSED`, then `APPOINTED` (naming the appointment),
    `REJECTED` (with a reason) or `WITHDRAWN`.
- One open choice per project (partial unique index). Server-only, never
  deleted.
- **Its guard:**
  - Only the project's Lead Investor proposes, on a live project, from an
    APPROVED firm, while the project has no live Solicitor. The project row
    is locked, so the check can't race.
  - A choice is never rewritten.
  - Only the project's Agent answers, once, while the choice is open.
  - Only the Lead withdraws; only an Admin appoints or rejects.
  - An appointment must be this project's, from the chosen firm.
- **`project_solicitors` gains:**
  - `conflictConfirmedAt`;
  - `feeQuoteGBP` (integer pence, 0 to £1bn) and `feeQuoteNote`;
  - `appointedDirectlyReason`.
- **The appointment guard now requires:**
  - a new appointment follows the open choice of that firm with no
    conflict raised, or carries `appointedDirectlyReason`;
  - the confirmation and quote come only from the Solicitor (never at
    insert);
  - INVITED → ACTIVE needs `conflictConfirmedAt`;
  - the confirmation and quote are fixed once accepted, and the reason
    never changes.

**Service:** `src/services/projects/solicitorSelection.ts`.

- `proposeSolicitorFirm`, `withdrawSolicitorChoice`,
  `answerSolicitorChoice` and `rejectSolicitorChoice` (the last needs
  `SOLICITOR_MANAGEMENT`).
- Each one is audited (`SOLICITOR_FIRM_CHOSEN`, `SOLICITOR_CHOICE_*`) and
  tells the other party (`project.solicitor` notification event).
- `solicitorChoiceView` gives a role-shaped view:
  - the Lead Investor, Agent and Admin see the choice, both declarations
    and the fee quote;
  - other investors on a visible project see only the firm and its SRA
    number;
  - anyone else gets nothing.
- `choicesToAppoint` feeds the KPIs.

**Changes in `solicitors.ts`:**

- `inviteSolicitor` takes an optional `overrideReason`. In one
  transaction it creates the appointment and closes the open choice:
  - **APPOINTED** for the chosen firm (with the reason if the Agent raised
    a conflict);
  - **REJECTED** ("Appointed another firm: …") when the Admin appointed a
    different firm with a reason.
- After appointing it tells the Lead Investor and Agent.
- Both acceptance paths need "no conflict of interest" and take an optional
  fee quote in pounds (stored in pence):
  - the invitation link records them while still INVITED, before the
    account is created;
  - the in-app instruction records them as it becomes ACTIVE.

**Display:**

- A shared `SolicitorChoicePanel` appears on the Overview tab of the
  investor and agent project pages:
  - **Lead Investor:** choose the firm, declare any link, or withdraw.
  - **Agent:** "I have no link" or "Raise a conflict".
  - **Investors:** the appointed firm, or "being chosen".
- The Admin's Solicitor tab shows:
  - the choice, the declarations and the Agent's answer;
  - "Turn down this choice";
  - the invite form, pre-set to the chosen firm, with a field for the
    reason to appoint directly;
  - the fee quote.
- The Solicitor's instruction and invitation forms add the conflict
  confirmation and the optional fee quote.
- KPIs add "Solicitor choices to appoint", noting raised conflicts.
- The GDPR export includes the person's choices and answers.

## Consequences

- Every new appointment comes from a checked, regulated firm. The SRA
  number and the check are on record.
- The SRA check is manual until OD-42 is decided.
- Firms created from old free-text names need checking before their next
  appointment. Their current projects carry on.
- ~~Solicitor fees stay outside PropLink: subscriptions are the only in-app
  payments (Q19).~~ Amended by ADR-087 (OD-44): the Lead Investor may pay
  the firm's invoiced fees by card, straight to the firm; client money still
  never moves through PropLink. Fees are recorded as Legal fees project costs.
