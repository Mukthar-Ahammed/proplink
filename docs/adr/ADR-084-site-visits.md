# ADR-084: Agent site visits and address access on acceptance

**Status:** Accepted (client change request, Phase B; owner decisions OD-36 and OD-39, 2026-11-26)
**Date:** 2026-11-26

## Context

ADR-083 (Phase A) cut the Landlord's form down to the basics and hid the
street and full postcode from Agents. The client's flow continues: an Agent
sees the listing, visits the property, then adds the detail. The owner
decided:

- The full address reaches an Agent only once the Landlord accepts their
  visit (OD-36).
- An Agent must visit before proposing.
- At most 5 Agents may have an open visit on one listing, and an Admin can
  change that.
- Visits need at least 24 hours' notice.
- The Agent marks the visit done, and the Landlord has 72 hours to dispute
  it (OD-39).

## Decision

### Data (migration `20261126010000_site_visits`, additive, with rollback)

- **`site_visits` table:** one to three proposed UTC times, the confirmed
  time (which must be one of them), the Agent's note, the Landlord's access
  notes, and the response, cancel, completion, dispute and resolution
  details.
- **Statuses:** `REQUESTED → CONFIRMED | DECLINED | CANCELLED | EXPIRED`;
  `CONFIRMED → COMPLETED | CANCELLED | EXPIRED`; `COMPLETED → DISPUTED`;
  `DISPUTED → COMPLETED | NO_SHOW`.
- **Constraints:**
  - Check constraints tie each status to the fields that prove it.
  - A partial unique index allows one open visit (REQUESTED or CONFIRMED) per
    Agent per listing.
- **Guard trigger:**
  - Only Agents insert, and a visit always starts as a request.
  - The listing, Agent and proposed times can't change.
  - Only the transitions above are allowed.
  - Requesting or confirming needs an approved listing with no offered or
    active mandate.
  - Inserts lock the listing and Agent rows, so the caps hold even when two
    requests race.
  - Only an Admin can resolve a dispute.
- **`site_visit_settings` table (single row):** 5 open visits per listing,
  10 open requests per Agent, 24 hours' notice, 30 days ahead, 72-hour
  dispute window. Each has a checked range, and Admins with listing
  moderation can edit them.
- **Privacy:** both tables are server-only (RLS on, no grants).

### Service (`src/services/landlord/siteVisits.ts`)

- **Agent:**
  - Request a visit. Rate-limited; verified Agent only; listing must be in
    the pool. Times are UK wall-clock converted to UTC by `src/lib/londonTime.ts`,
    so clock changes are handled. Each time must give enough notice, be
    within the window, and start between 08:00 and 19:00.
  - One open visit at a time, and no new request after a visit that took
    place. After a Landlord declines or cancels, the Agent waits 14 days;
    after a no-show, they can't ask again.
  - Cancel; mark done once the confirmed time has started; list own visits.
- **Landlord:**
  - List visits on their own listing, with the agency name.
  - Accept one suggested time, with optional access notes. This is the
    moment the address is shared, audited with `addressShared: true`.
  - Decline; cancel, which takes the address away again.
  - Dispute within the window. This also opens a case in the Admin queue,
    with its SLA.
- **Admin:** decide a dispute (case management permission). A `NO_SHOW`
  decision withdraws the Agent's open proposal (except a grandfathered one)
  and closes their chat for the listing. Edit the visit rules (listing
  moderation permission).
- **Free text:** plain text only. Emails, phone numbers, links and markup
  are removed, because contact goes through Messages (Q10).
- **Scoping:** every query is scoped by the Agent or the listing owner, and
  every status change is a conditional update. Every action is audited.
- **Emails:** carry no address, names or times; the reader signs in to see
  them. Notification events are `visit.landlord` and `visit.agent`.

### Address and proposal rules (`siteVisitAccess.ts`)

- **When the address is shown.** The street, full postcode and exact
  location are shown to an Agent while their visit is CONFIRMED. After it
  is COMPLETED (or DISPUTED, pending an Admin), they stay visible as long as
  the Agent's proposal isn't withdrawn or declined. OD-37 grandfathered
  proposals keep the address as before.
- **Access notes** show only while the visit is CONFIRMED.
- **When it stops.** Listings with another Agent's offered or active
  mandate already disappear from the marketplace. When a mandate becomes
  active, the other Agents' open visits are cancelled. Withdrawing a
  listing cancels all its open visits.
- **Proposals need a COMPLETED visit** (`VISIT_FIRST_MESSAGE`), except
  proposals grandfathered under OD-37.
- **No separate access table.** Access is worked out from the visit and
  proposal records, so there is no access table that could drift out of
  step with them. Every grant appears in the audit log as
  `SITE_VISIT_CONFIRMED`.

### Housekeeping

`GET /api/jobs/site-visits` runs hourly on Vercel Cron with `CRON_SECRET`.
It sends one reminder to both sides for visits in the next 24 hours, using
`reminderSentAt` to make sure each reminder is sent once. It expires
requests whose times have all passed, and confirmed visits not marked done
within 7 days. A new request also expires stale ones on that listing first.

### Pages

- **Agent:** a "Site visit" tab on `/agent/marketplace/[id]` (request,
  status, address and access notes once confirmed, cancel, "I've visited").
  The proposal tab is locked until the visit is done. A new `/agent/visits`
  list page is in the menu.
- **Landlord:** a "Visits" tab on `/landlord/listings/[id]` (accept a time
  with access notes, decline, cancel, dispute).
- **Admin:** `/admin/site-visits` (case management) lists disputes and the
  visit rules.

### Privacy

- **Data export:** includes the member's visits, with only the text they
  wrote themselves.
- **Erasure:** cancels the member's open visits and clears their visit
  notes.

## Consequences

- Agents can't propose without visiting, so proposals rest on what an Agent
  has actually seen. Landlords control who learns the address, one Agent at
  a time.
- Once an Agent has seen the address it can't be taken back from their
  memory. Cancelling stops showing it, and the audit log records every
  grant.
- The job needs an hourly cron (Vercel Pro or another scheduler). If it
  runs daily instead, the only effect is that reminders arrive less
  precisely, because stale requests also expire when someone makes a new
  request on that listing.
- Phase C (the Agent's property report) builds on completed visits.
