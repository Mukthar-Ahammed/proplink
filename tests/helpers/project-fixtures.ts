import { randomUUID } from "node:crypto";
import { legacyRound } from "./agent-competition-fixtures";

import type { Client } from "pg";

/**
 * Phase 4 database-test fixtures: people, an approved Landlord listing, an
 * ACTIVE mandate and a published project, created straight in the disposable
 * database (the Phase 2 services that normally create them are tested
 * elsewhere). Every row is unique per call; nothing is cleaned up.
 */

export type Person = { profileId: string; legacyUserId: string };

const created: string[] = [];

/**
 * Deactivates every account this file created, so later runs' announcement
 * tests (which email every eligible member) do not grow without bound.
 * Call from afterAll.
 */
export async function retirePeople(client: Client) {
  const ids = created.splice(0);
  if (ids.length === 0) return;
  // Profile and legacy user together: their consistency is checked at commit.
  await client.query(
    `WITH retired AS (
       UPDATE public.profiles SET active = false WHERE id = ANY($1::uuid[]) RETURNING "legacyUserId"
     )
     UPDATE public."User" SET active = false WHERE id IN (SELECT "legacyUserId" FROM retired)`,
    [ids],
  );
}
export type Role = "ADMIN" | "LANDLORD" | "AGENT" | "INVESTOR" | "SOLICITOR" | "BUYER";

/**
 * Test-only: gives an Admin a permission directly (Phase 6, ADR-058). The app
 * can only grant through a request approved by a second super-admin; this
 * fixture skips that by disabling triggers for one statement, which needs the
 * disposable database's superuser and is never possible for the app.
 */
export async function grantAdminPermission(
  client: Client,
  profileId: string,
  permission: string,
) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO public.admin_permission_grants (id, "profileId", permission)
       VALUES ($1, $2, $3::"AdminPermission")`,
      [randomUUID(), profileId, permission],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * OD-27: test Agents are pre-invite accounts; mark one as authorised by
 * PropLink. Replica mode skips the Admin-only guard (disposable DB only).
 */
export async function authoriseTestAgent(client: Client, profileId: string) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO public.agent_migrations ("profileId", status, "confirmedAt", "authorisedAt", "authorisedBy", "updatedAt")
       VALUES ($1, 'AUTHORISED', now(), now(), $1, now())
       ON CONFLICT ("profileId") DO NOTHING`,
      [profileId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function person(
  client: Client,
  role: Role,
  options: {
    kyc?: boolean;
    subscribed?: boolean;
    name?: string;
    /** Agent only: authorised by PropLink as an existing Agent (default true, OD-27). */
    authorised?: boolean;
    /** Admin only: permissions to hold (default SUPER_ADMIN; [] for none). */
    adminPermissions?: string[];
  } = {},
): Promise<Person> {
  const profileId = randomUUID();
  const legacyUserId = `p4-${profileId}`;
  created.push(profileId);
  const email = `p4-${profileId}@proplink.test`;
  await client.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    profileId,
    email,
  ]);
  await client.query(
    `INSERT INTO public."User" (id, email, name, role) VALUES ($1, $2, 'Phase 4 Test', $3::"Role")`,
    [legacyUserId, email, role],
  );
  await client.query(
    `UPDATE public.profiles SET role = $2::"Role", "legacyUserId" = $3, name = $4 WHERE id = $1`,
    [profileId, role, legacyUserId, options.name ?? `Name ${profileId.slice(0, 8)}`],
  );
  const kyc = options.kyc ?? (role === "LANDLORD" || role === "INVESTOR");
  if (kyc) {
    await client.query(
      `WITH u AS (UPDATE public."User" SET "kycStatus" = 'APPROVED' WHERE id = $2 RETURNING 1)
       UPDATE public.profiles SET "kycStatus" = 'APPROVED' WHERE id = $1`,
      [profileId, legacyUserId],
    );
  }
  if (role === "ADMIN") {
    for (const permission of options.adminPermissions ?? ["SUPER_ADMIN"]) {
      await grantAdminPermission(client, profileId, permission);
    }
  }
  if (role === "AGENT") {
    await client.query(
      `INSERT INTO public.agent_company_checks
         ("profileId", "companyNumber", "companyName", "companyStatus", result, provider, "checkedAt", "updatedAt")
       VALUES ($1, '12345678', 'PROPLINK DEMO ESTATES LIMITED', 'active', 'VERIFIED', 'mock', now(), now())`,
      [profileId],
    );
  }
  if (role === "AGENT" && (options.authorised ?? true)) {
    await authoriseTestAgent(client, profileId);
  }
  if ((role === "AGENT" || role === "INVESTOR") && (options.subscribed ?? true)) {
    await subscribe(client, profileId, role === "AGENT" ? "AGENT" : "CO_INVESTOR");
  }
  return { profileId, legacyUserId };
}

export async function subscribe(
  client: Client,
  profileId: string,
  audience: "AGENT" | "LEAD_INVESTOR" | "CO_INVESTOR" | "SOLICITOR",
  status = "ACTIVE",
) {
  await client.query(
    `INSERT INTO public.subscriptions (id, "profileId", audience, interval, provider, "providerSubscriptionId",
       "providerPriceId", status, "currentPeriodEnd", "lastEventAt", "updatedAt")
     VALUES ($1, $2, $3::"SubscriptionAudience", 'MONTH', 'mock', $4, 'price_test', $5::"SubscriptionStatus",
       now() + interval '30 days', now(), now())
     ON CONFLICT ("providerSubscriptionId") DO UPDATE SET status = EXCLUDED.status, "lastEventAt" = now()`,
    [randomUUID(), profileId, audience, `sub_${profileId}_${audience}`, status],
  );
}

/** An approved listing with one photo and one document (and an ownership document). */
export async function approvedListing(
  client: Client,
  owner: Person,
  admin: Person,
): Promise<{
  listingId: string;
  photoId: string;
  documentId: string;
  ownershipId: string;
}> {
  const listingId = randomUUID();
  await client.query(
    `INSERT INTO public.landlord_listings
       (id, "ownerId", "createdBy", status, title, "addressLine1", city, postcode, description,
        "submittedAt", "reviewedAt", "reviewedBy", "updatedAt")
     VALUES ($1, $2, $2, 'APPROVED', 'Landlord private title', '1 Secret Street',
       'Town-' || left($1::uuid::text, 8), 'LS6 2AB', 'A terrace needing work.', now(), now(), $3, now())`,
    [listingId, owner.profileId, admin.profileId],
  );
  await legacyRound(client, listingId);
  const file = async (kind: string, name: string, type: string) => {
    const fileId = randomUUID();
    await client.query(
      `INSERT INTO public.uploaded_files (id, "ownerId", purpose, status, "originalName",
         "declaredType", "sizeBytes", sha256, "storageKey", previewable, "updatedAt")
       VALUES ($1, $2, 'document', 'AVAILABLE', $3, $4, 10, $5, $6, $7, now())`,
      [
        fileId,
        owner.profileId,
        name,
        type,
        "e".repeat(64),
        `files/${fileId}`,
        kind === "PHOTO",
      ],
    );
    await client.query(
      `INSERT INTO public.landlord_listing_files ("listingId", "fileId", kind)
       VALUES ($1, $2, $3::"LandlordListingFileKind")`,
      [listingId, fileId, kind],
    );
    return fileId;
  };
  const ownershipId = await file("OWNERSHIP_DOCUMENT", "title.pdf", "application/pdf");
  const photoId = await file("PHOTO", "front.jpg", "image/jpeg");
  const documentId = await file("DOCUMENT", "survey.pdf", "application/pdf");
  return { listingId, photoId, documentId, ownershipId };
}

/** Proposal → offered → ACTIVE mandate, directly in SQL. */
export async function activeMandate(
  client: Client,
  listingId: string,
  agent: Person,
): Promise<string> {
  const proposalId = randomUUID();
  await client.query(
    `INSERT INTO public.agent_proposals
       (id, "listingId", "agentId", "valuationGBP", "feeType", "feeBasisPoints", "contractMonths",
        terms, pitch, "updatedAt")
     VALUES ($1, $2, $3, 18000000, 'PERCENT', 125, 6,
       'We manage the refurbishment and the sale within six months.',
       'Specialists in distressed terraced housing in north Leeds.', now())`,
    [proposalId, listingId, agent.profileId],
  );
  const mandateId = randomUUID();
  await client.query(
    `INSERT INTO public.mandates (id, "listingId", "agentId", "proposalId", "valuationGBP", "feeType",
       "feeBasisPoints", "contractMonths", terms, "updatedAt")
     VALUES ($1, $2, $3, $4, 18000000, 'PERCENT', 125, 6, 'Agreed terms.', now())`,
    [mandateId, listingId, agent.profileId, proposalId],
  );
  await client.query(
    `UPDATE public.mandates SET status = 'ACTIVE', "respondedAt" = now(), "acceptedAt" = now(),
       "endsAt" = now() + interval '6 months', "updatedAt" = now() WHERE id = $1`,
    [mandateId],
  );
  return mandateId;
}

export const TERMS = {
  title: "North Leeds terrace refurbishment",
  summary: "Full refurbishment of a three-bed terrace, then sale on the open market.",
  mode: "REFURBISHMENT",
  capitalRequired: "100000",
  minimumPledge: "1000",
  fundingDeadline: new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10),
  purchase: "150000",
  marketValue: "220000",
  expectedProfit: "30000",
  expectedMonths: "9",
};

/** A future vision that passes the publishing checks (ADR-093). */
export const FUTURE_VISION = {
  budget: [
    { label: "Strip-out and kitchen", lowGBP: "1200000", highGBP: "1500000" },
    { label: "Roof and rewire", lowGBP: "1300000", highGBP: "1500000" },
  ],
  targetFinishOn: "2027-09-30",
  forecastSaleGBP: "25000000",
  comparables: [
    {
      description: "Refurbished three-bed terrace nearby",
      priceGBP: "24500000",
      soldOn: "2026-06-01",
      source: "Land Registry",
    },
  ],
};

/**
 * The mandated Agent's submitted report (version 1) proposing `priceGBP`
 * with a complete future vision, and the Landlord's agreement to that price
 * (ADR-093): what publishing to investors needs. Written in SQL; the report
 * and agreement flows are tested in their own suites.
 */
export async function agreedPrice(
  client: Client,
  chain: { listingId: string; mandateId: string; agent: Person; landlord: Person },
  priceGBP = "15000000",
) {
  const reportId = randomUUID();
  await client.query(
    `INSERT INTO public.agent_property_reports (id, "listingId", "agentId", title, "valueNowGBP",
       "proposedPriceGBP", "forecastSaleGBP", version, "submittedAt", "updatedAt")
     VALUES ($1, $2, $3, 'Agent report', 16000000, $4, 25000000, 1, now(), now())`,
    [reportId, chain.listingId, chain.agent.profileId, priceGBP],
  );
  const snapshot = {
    title: "Agent report",
    description: "Three-bed terrace inspected on a site visit.",
    descriptionSource: "AGENT",
    facts: {},
    conditions: [],
    works: { lowGBP: "2500000", highGBP: "3000000", notes: null },
    valuation: { nowGBP: "16000000", afterWorksGBP: "25000000" },
    price: { proposedGBP: priceGBP },
    valuationComparables: [
      {
        description: "Similar terrace, same street",
        priceGBP: "15800000",
        soldOn: null,
        source: null,
      },
    ],
    futureVision: FUTURE_VISION,
    files: [],
    visitedAt: null,
  };
  await client.query(
    `INSERT INTO public.agent_property_report_versions ("reportId", version, snapshot)
     VALUES ($1, 1, $2)`,
    [reportId, JSON.stringify(snapshot)],
  );
  await client.query(
    `INSERT INTO public.listing_price_agreements (id, "listingId", "mandateId", "reportId",
       "reportVersion", "priceGBP", "agreedBy")
     VALUES ($1, $2, $3, $4, 1, $5, $6)`,
    [
      randomUUID(),
      chain.listingId,
      chain.mandateId,
      reportId,
      priceGBP,
      chain.landlord.profileId,
    ],
  );
  return { reportId };
}

/**
 * A whole chain: Admin, Landlord, Agent, approved listing and ACTIVE mandate,
 * with the price agreed on a submitted report, so it can be published.
 */
export async function mandateChain(client: Client, options: { priced?: boolean } = {}) {
  const admin = await person(client, "ADMIN");
  const landlord = await person(client, "LANDLORD");
  const agent = await person(client, "AGENT");
  const listing = await approvedListing(client, landlord, admin);
  const mandateId = await activeMandate(client, listing.listingId, agent);
  const chain = { admin, landlord, agent, mandateId, ...listing };
  if (options.priced !== false) await agreedPrice(client, chain);
  return chain;
}

/**
 * An APPROVED panel firm (ADR-086), created in SQL with a random SRA number:
 * added unchecked, then approved with a recorded check.
 */
export async function approvedFirm(
  client: Client,
  admin: Person,
  name = "Lawful & Co LLP",
): Promise<string> {
  const id = randomUUID();
  const sra = String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8);
  await client.query(
    `INSERT INTO public.solicitor_firms (id, name, "sraNumber", "createdBy", "updatedAt")
     VALUES ($1, $2, $3, $4, now())`,
    [id, name, sra, admin.profileId],
  );
  await client.query(
    `UPDATE public.solicitor_firms SET status = 'APPROVED', "checkedAt" = now(),
       "checkedBy" = $2, "checkNote" = 'Test fixture: SRA register checked', "updatedAt" = now()
     WHERE id = $1`,
    [id, admin.profileId],
  );
  return id;
}

/** An ACTIVE Solicitor on a project, created in SQL (the invitation flow is tested elsewhere). */
export async function activeSolicitor(
  client: Client,
  projectId: string,
  admin: Person,
): Promise<Person> {
  const solicitor = await person(client, "SOLICITOR", { kyc: false });
  const firmId = await approvedFirm(client, admin);
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.project_solicitors (id, "projectId", email, name, firm, "firmId", "tokenHash", "expiresAt", "invitedBy", "appointedDirectlyReason", "updatedAt")
     VALUES ($1, $2, $3, 'Sam Solicitor', 'Lawful & Co LLP', $6, $4, now() + interval '7 days', $5, 'Test fixture: appointed directly', now())`,
    [
      id,
      projectId,
      `p4-${solicitor.profileId}@proplink.test`,
      id.replace(/-/g, "").padEnd(64, "0"),
      admin.profileId,
      firmId,
    ],
  );
  await client.query(
    `UPDATE public.project_solicitors SET status = 'ACTIVE', "profileId" = $2, "acceptedAt" = now(),
       "conflictConfirmedAt" = now(), "updatedAt" = now()
     WHERE id = $1`,
    [id, solicitor.profileId],
  );
  return solicitor;
}
