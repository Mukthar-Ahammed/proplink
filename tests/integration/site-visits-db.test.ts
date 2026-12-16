import { randomUUID } from "node:crypto";
import { legacyRound } from "../helpers/agent-competition-fixtures";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { authoriseTestAgent } from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  consumeRateLimits: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/services/email/mailer", () => ({
  sendSiteVisitEmail: vi.fn().mockResolvedValue(undefined),
}));

import { KycStatus, Role } from "@/generated/prisma/enums";
import { toLondonLocalInput } from "@/lib/londonTime";
import { getMarketplaceListing } from "@/services/landlord/marketplace";
import {
  acceptVisit,
  cancelVisitAsLandlord,
  listVisitsForOwner,
  requestVisit,
} from "@/services/landlord/siteVisits";

/**
 * ADR-084 (migration 20261126010000) against the disposable local Postgres:
 * the database guard, and the address-on-acceptance flow through the real
 * services. Rows stay in the throwaway database.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (hasDb) await client.end();
});

type Person = { profileId: string; legacyUserId: string };

async function person(role: "ADMIN" | "LANDLORD" | "AGENT"): Promise<Person> {
  const profileId = randomUUID();
  const legacyUserId = `visit-${profileId}`;
  const email = `visit-${profileId}@proplink.test`;
  await client.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    profileId,
    email,
  ]);
  await client.query(
    `INSERT INTO public."User" (id, email, name, role) VALUES ($1, $2, 'Visit Test', $3::"Role")`,
    [legacyUserId, email, role],
  );
  await client.query(
    `UPDATE public.profiles SET role = $2::"Role", "legacyUserId" = $3, name = 'Visit Test' WHERE id = $1`,
    [profileId, role, legacyUserId],
  );
  if (role === "AGENT") {
    await authoriseTestAgent(client, profileId);
    await client.query(
      `INSERT INTO public.agent_company_checks
         ("profileId", "companyNumber", "companyName", "companyStatus", result, provider, "checkedAt", "updatedAt")
       VALUES ($1, '12345678', 'PROPLINK DEMO ESTATES LIMITED', 'active', 'VERIFIED', 'mock', now(), now())`,
      [profileId],
    );
  }
  return { profileId, legacyUserId };
}

async function approvedListing(owner: Person, admin: Person): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.landlord_listings
       (id, "ownerId", "createdBy", status, title, "addressLine1", city, postcode,
        "requiredWork", "submittedAt", "reviewedAt", "reviewedBy", "updatedAt")
     VALUES ($1, $2, $2, 'APPROVED', 'Visit terrace', '12 Mill Lane', 'Leeds', 'LS6 2AB',
             'New roof', now(), now(), $3, now())`,
    [id, owner.profileId, admin.profileId],
  );
  await legacyRound(client, id);
  return id;
}

const insertVisit = (listingId: string, agentId: string, status = "REQUESTED") =>
  client.query(
    `INSERT INTO public.site_visits (id, "listingId", "agentId", status, "proposedSlots", "updatedAt")
     VALUES ($1, $2, $3, $4::"SiteVisitStatus", ARRAY[now() + interval '2 days'], now())`,
    [randomUUID(), listingId, agentId, status],
  );

/** Two days ahead at 10:00 UK time, as the agent's form sends it. */
function slotInput(): string {
  const day = toLondonLocalInput(new Date(Date.now() + 2 * 86_400_000)).slice(0, 10);
  return `${day}T10:00`;
}

describe.skipIf(!hasDb)("site visits: database guard", () => {
  it("starts as a request from an Agent on an approved listing", async () => {
    const [admin, landlord, agent] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("AGENT"),
    ];
    const id = await approvedListing(landlord, admin);
    await expect(insertVisit(id, agent.profileId, "CONFIRMED")).rejects.toThrow(
      /starts as a request/,
    );
    await expect(insertVisit(id, landlord.profileId)).rejects.toThrow(/Only Agents/);
    await client.query(
      `UPDATE public.landlord_listings SET status = 'WITHDRAWN', "withdrawnAt" = now() WHERE id = $1`,
      [id],
    );
    await expect(insertVisit(id, agent.profileId)).rejects.toThrow(/not open to visits/);
  });

  it("allows one open visit per Agent and caps open visits per listing", async () => {
    const [admin, landlord] = [await person("ADMIN"), await person("LANDLORD")];
    const id = await approvedListing(landlord, admin);
    const agents = [];
    for (let i = 0; i < 6; i += 1) agents.push(await person("AGENT"));
    await insertVisit(id, agents[0].profileId);
    await expect(insertVisit(id, agents[0].profileId)).rejects.toThrow(
      /site_visits_one_open/,
    );
    for (const agent of agents.slice(1, 5)) await insertVisit(id, agent.profileId);
    await expect(insertVisit(id, agents[5].profileId)).rejects.toThrow(
      /maximum number of open visits/,
    );
  });

  it("only moves along the allowed path", async () => {
    const [admin, landlord, agent] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("AGENT"),
    ];
    const id = await approvedListing(landlord, admin);
    await insertVisit(id, agent.profileId);
    await expect(
      client.query(
        `UPDATE public.site_visits SET status = 'COMPLETED', "completedAt" = now() WHERE "listingId" = $1`,
        [id],
      ),
    ).rejects.toThrow();
    await expect(
      client.query(
        `UPDATE public.site_visits SET "agentId" = $2 WHERE "listingId" = $1`,
        [id, landlord.profileId],
      ),
    ).rejects.toThrow(/cannot change/);
    // A confirmed time must be one the Agent suggested.
    await expect(
      client.query(
        `UPDATE public.site_visits SET status = 'CONFIRMED', "confirmedSlot" = now(), "respondedAt" = now()
          WHERE "listingId" = $1`,
        [id],
      ),
    ).rejects.toThrow(/site_visits_slots/);
  });
});

describe.skipIf(!hasDb)("site visits: address on acceptance (OD-36)", () => {
  it("shows the address to the accepted Agent only, and takes it away on cancel", async () => {
    const [admin, landlord, agent, other] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("AGENT"),
      await person("AGENT"),
    ];
    const id = await approvedListing(landlord, admin);
    const asAgent = (p: Person) => ({ ...p, role: Role.AGENT });
    const owner = { ...landlord, role: Role.LANDLORD, kycStatus: KycStatus.APPROVED };

    const before = await getMarketplaceListing(asAgent(agent), id);
    expect(before).toMatchObject({
      ok: true,
      data: { addressVisible: false, postcode: null },
    });

    const requested = await requestVisit(asAgent(agent), id, { slots: [slotInput()] });
    expect(requested).toMatchObject({ ok: true });
    const [visit] = (await listVisitsForOwner(owner, id)) ?? [];
    expect(visit).toMatchObject({ status: "REQUESTED" });

    expect(
      await acceptVisit(owner, visit.id, {
        slot: visit.proposedSlots[0].toISOString(),
        accessNotes: "Key safe by the back door",
      }),
    ).toEqual({ ok: true });
    expect(await getMarketplaceListing(asAgent(agent), id)).toMatchObject({
      data: {
        addressVisible: true,
        addressLine1: "12 Mill Lane",
        postcode: "LS6 2AB",
        myVisit: { status: "CONFIRMED", accessNotes: "Key safe by the back door" },
      },
    });
    // Another Agent still sees the district only.
    const theirs = await getMarketplaceListing(asAgent(other), id);
    expect(JSON.stringify(theirs)).not.toMatch(/Mill Lane|2AB|Key safe/);

    expect(await cancelVisitAsLandlord(owner, visit.id, "")).toEqual({ ok: true });
    expect(await getMarketplaceListing(asAgent(agent), id)).toMatchObject({
      data: { addressVisible: false, addressLine1: null, myVisit: { accessNotes: null } },
    });
  });

  it("never lets one Landlord act on another Landlord's visit", async () => {
    const [admin, landlord, stranger, agent] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("LANDLORD"),
      await person("AGENT"),
    ];
    const id = await approvedListing(landlord, admin);
    await requestVisit({ ...agent, role: Role.AGENT }, id, { slots: [slotInput()] });
    const owner = { ...landlord, role: Role.LANDLORD, kycStatus: KycStatus.APPROVED };
    const [visit] = (await listVisitsForOwner(owner, id)) ?? [];
    const intruder = { ...stranger, role: Role.LANDLORD, kycStatus: KycStatus.APPROVED };
    expect(await listVisitsForOwner(intruder, id)).toBeNull();
    expect(
      await acceptVisit(intruder, visit.id, {
        slot: visit.proposedSlots[0].toISOString(),
      }),
    ).toMatchObject({ ok: false, status: 404 });
  });
});
