# ADR-083: Short Landlord listing form, postcode lookup, written listing text and address on acceptance

**Status:** Accepted (client change request; owner decisions OD-36 to OD-39, 2026-11-26)
**Date:** 2026-11-26

## Context

The client asked for three changes to the Landlord → Agent step:

1. Landlords should not have to type much. Basic details should fill in the
   rest (title, description and so on), and a postcode should fetch the
   location.
2. Landlords should not have to upload many photos or details.
3. The Agent does the detailed work: they see the Landlord's listing, visit
   the property, then add the full details in their own way.

The owner then decided the full street address and postcode should reach an
Agent only once the Landlord accepts them (OD-36). Until now any verified
Agent saw the full address on the listing page (OD-23 safe default).

The work is split into phases:

- **Phase A (this ADR):** the short form, the postcode lookup, the written
  text, and the address rule.
- **Phase B:** site visit requests, and access to the address when a visit
  is accepted.
- **Phase C:** the Agent's property report, linked to proposals and used to
  pre-fill the investor project.

## Decision

### Short form (OD-38)

The Landlord gives only:

- postcode;
- house number and street;
- property or land, and the type (picked from a list);
- quick condition ticks (`LandlordConditionTag`) and an optional one-line
  note (max 300 characters);
- desired outcome;
- the ownership document, which stays required (Q5 anti-fraud).

Photos and land area are optional. To submit, a listing needs: the address,
property or land, a description, at least one of "what needs doing" (ticks,
note or typed work), the desired outcome, and the ownership document. The
Landlord also ticks "the details are accurate", stored as
`detailsConfirmedAt`.

### Postcode lookup

- **Interface and providers.** `PostcodeLookupService` has two
  implementations: postcodes.io (free, no key, Open Government Licence data)
  and a mock. The provider is chosen by `POSTCODE_LOOKUP_PROVIDER`. Tests
  use the mock; production refuses it.
- **Limits.** The postcode format is checked before the rate limit is
  charged. Each user gets 30 lookups a minute. Found results are cached in
  Redis for 30 days; "not found" results and outages are not cached.
- **Safe outbound call.** The server calls a fixed host with only the
  compact postcode, a 3 s timeout and no redirects, and checks the response
  against a schema. Nothing about the user is sent.
- **The server is the authority.** It looks the postcode up again whenever
  it saves one and fills `adminDistrict`, `region`, `latitude`, `longitude`
  and `postcodeCheckedAt` itself. A lookup in the browser (server action
  `lookupPostcodeAction`) only pre-fills the town field. An outage never
  blocks the Landlord: the postcode is kept and the town is typed by hand.
- **Street addresses.** A paid "pick your address" provider is OD-35. Until
  then the street is typed.

### Written listing text

`src/services/landlord/autofill.ts` writes the title, description, defects
and work required.

- **AI path.** It uses the existing AI assistant pipeline (ADR-036:
  cleaning, 10 calls an hour, daily token budget, plain-text output), and
  waits at most 20 s for it.
- **Template fallback.** If AI is disabled, over budget, failing, slow or
  empty, a fixed template is used instead, so the listing is never empty.
- **Where the text came from.** `textSource` records AI, TEMPLATE or
  LANDLORD. It becomes LANDLORD once the Landlord edits the text.
- **Rewriting.** "Rewrite the text for me" asks for confirmation, then
  rewrites the text from the saved answers.

This replaces the old optional assistant panel (`AiAssistantPanel` is
removed).

### Address on acceptance (OD-36, OD-37)

- **The AI never sees the address.** It receives only the town and postcode
  district (e.g. "Leeds (LS6)").
- **Generated text is cleaned.** Any full postcode or the listing's street
  name is removed from it.
- **Typed text is checked.** Text the Landlord or an Admin types that
  contains them (title, description, defects, work, note) is refused with a
  message explaining why.
- **Agents' listing page.** `getMarketplaceListing` returns the street and
  full postcode only when `addressVisible` is true; otherwise it returns the
  town and district.
  - Until Phase B adds accepted visits, `addressVisible` is true only for an
    agent whose proposal was already open at deploy time.
  - The migration marks those proposals once with
    `agent_proposals.addressGrandfathered`. A trigger refuses any later
    insert or update that would set it.
  - Mandated Agents keep the address through the mandate page, as before.
- **Search.** Marketplace search matches the postcode district only, so a
  partial full postcode can't be used to find a listing's exact postcode.

### Schema

Migration `20261126000000_landlord_quick_listing`, additive, with
`rollback.sql`:

- **New types:** `LandlordConditionTag` and `LandlordTextSource`.
- **New `landlord_listings` columns:** `conditionTags`, `conditionNote`,
  `adminDistrict`, `region`, `latitude`, `longitude`, `postcodeCheckedAt`,
  `textSource`, `detailsConfirmedAt`.
- **New checks:** text lengths, coordinates set together and inside the UK,
  and `detailsConfirmedAt` only on a submitted listing.
- **`agent_proposals`:** the new `addressGrandfathered` column, its one-off
  backfill, and the guard trigger.

## Consequences

- TRD LL-1 fields are still stored. Description, defects and work are now
  written by the system for the Landlord to check, and land area is
  optional.
- Existing listings are untouched: every new column is nullable or
  defaulted, and old typed "work required" still meets the submission
  check.
- Agents with no open proposal stop seeing street addresses on deploy.
  Agents now see the Landlord's quick condition answers.
- postcodes.io is a new outbound dependency. It is free, keyless and
  rate-limited; when it is down the form still works by hand.
- Phase B adds `SiteVisit` and a proper `ListingAddressAccess` grant table.
  The proposal-based check then becomes a fallback for older proposals only.
