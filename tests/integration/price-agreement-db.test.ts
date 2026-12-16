import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  FUTURE_VISION,
  mandateChain,
  TERMS,
  type Person,
} from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  consumeRateLimits: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/services/email/mailer", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return Object.fromEntries(
    Object.keys(actual).map((name) => [name, vi.fn().mockResolvedValue(undefined)]),
  );
});

import { KycStatus, Role } from "@/generated/prisma/enums";
import {
  agreePrice,
  checkValuationGap,
  priceViewForOwner,
  respondToRicsOffer,
  reviewValuationGapAlert,
  setAskingPrice,
} from "@/services/landlord/priceAgreement";
import { publishProject, updateProjectTerms } from "@/services/projects/projects";

/**
 * Developer Brief v3.0 §4 steps 3 to 5 (ADR-093; migration
 * 20261214000000_price_agreement_and_future_vision) against the disposable
 * local Postgres: the valuation-gap alert at the threshold, the RICS offer,
 * the Landlord's price agreement and the publishing gate, through the real
 * services; and the database rules underneath. Report versions are written
 * in SQL (the report editor and submit flow have their own suites). Rows
 * stay in the throwaway database.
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

const landlordActor = (p: Person) => ({
  profileId: p.profileId,
  legacyUserId: p.legacyUserId,
  role: Role.LANDLORD,
  kycStatus: KycStatus.APPROVED,
});
const agentActor = (p: Person) => ({
  profileId: p.profileId,
  legacyUserId: p.legacyUserId,
  role: Role.AGENT,
});

type Chain = Awaited<ReturnType<typeof mandateChain>>;

/** Write the mandated Agent's report version `version` (creating the report on version 1). */
async function submitVersion(
  chain: Chain,
  version: number,
  options: {
    valueNowGBP?: string | null;
    proposedGBP?: string | null;
    comparables?: boolean;
    futureVision?: boolean;
  } = {},
): Promise<string> {
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM public.agent_property_reports WHERE "listingId" = $1 AND "agentId" = $2`,
    [chain.listingId, chain.agent.profileId],
  );
  let reportId = existing.rows[0]?.id;
  if (!reportId) {
    reportId = randomUUID();
    await client.query(
      `INSERT INTO public.agent_property_reports (id, "listingId", "agentId", version, "submittedAt", "updatedAt")
       VALUES ($1, $2, $3, $4, now(), now())`,
      [reportId, chain.listingId, chain.agent.profileId, version],
    );
  } else {
    await client.query(
      `UPDATE public.agent_property_reports SET version = $2, "submittedAt" = now(), "updatedAt" = now() WHERE id = $1`,
      [reportId, version],
    );
  }
  const snapshot = {
    title: "Agent report",
    description: "Report.",
    descriptionSource: "AGENT",
    facts: {},
    conditions: [],
    works: { lowGBP: null, highGBP: null, notes: null },
    valuation: {
      nowGBP: options.valueNowGBP === undefined ? "16000000" : options.valueNowGBP,
      afterWorksGBP: null,
    },
    price: {
      proposedGBP: options.proposedGBP === undefined ? "16000000" : options.proposedGBP,
    },
    valuationComparables:
      options.comparables === false
        ? []
        : [
            {
              description: "Similar terrace",
              priceGBP: "15900000",
              soldOn: null,
              source: null,
            },
          ],
    futureVision:
      options.futureVision === false
        ? { budget: [], targetFinishOn: null, forecastSaleGBP: null, comparables: [] }
        : FUTURE_VISION,
    files: [],
    visitedAt: null,
  };
  await client.query(
    `INSERT INTO public.agent_property_report_versions ("reportId", version, snapshot) VALUES ($1, $2, $3)`,
    [reportId, version, JSON.stringify(snapshot)],
  );
  return reportId;
}

async function alerts(listingId: string) {
  const rows = await client.query<{
    gapBasisPoints: number;
    ricsResponse: string | null;
  }>(
    `SELECT "gapBasisPoints", "ricsResponse" FROM public.valuation_gap_alerts WHERE "listingId" = $1`,
    [listingId],
  );
  return rows.rows;
}

describe.skipIf(!hasDb)("valuation-gap alert (brief §4 step 4)", () => {
  it("fires above the 10% threshold, not at it, and once per version and asking price", async () => {
    const chain = await mandateChain(client, { priced: false });
    const landlord = landlordActor(chain.landlord);
    // £200,000 asked; a valuation of £180,000 is exactly 10%: no alert.
    expect((await setAskingPrice(landlord, chain.listingId, "200000")).ok).toBe(true);
    const reportId = await submitVersion(chain, 1, { valueNowGBP: "18000000" });
    expect(await checkValuationGap(reportId, 1, chain.agent.legacyUserId)).toBe(false);
    expect(await alerts(chain.listingId)).toEqual([]);

    // The brief's example: £160,000 against £200,000 is 20%.
    await submitVersion(chain, 2, { valueNowGBP: "16000000" });
    expect(await checkValuationGap(reportId, 2, chain.agent.legacyUserId)).toBe(true);
    expect(await checkValuationGap(reportId, 2, chain.agent.legacyUserId)).toBe(true);
    expect(await alerts(chain.listingId)).toEqual([
      { gapBasisPoints: 2000, ricsResponse: null },
    ]);

    // A new asking price is checked again against the latest report.
    expect((await setAskingPrice(landlord, chain.listingId, "250000")).ok).toBe(true);
    expect((await alerts(chain.listingId)).map((a) => a.gapBasisPoints).sort()).toEqual([
      2000, 3600,
    ]);
  });

  it("records the landlord's answer to the RICS offer once, and the Admin review", async () => {
    const chain = await mandateChain(client, { priced: false });
    await setAskingPrice(landlordActor(chain.landlord), chain.listingId, "200000");
    const reportId = await submitVersion(chain, 1, { valueNowGBP: "15000000" });
    await checkValuationGap(reportId, 1, chain.agent.legacyUserId);
    const view = await priceViewForOwner(landlordActor(chain.landlord), chain.listingId);
    expect(view?.gap).toMatchObject({ gapBasisPoints: 2500, ricsResponse: null });
    const alertId = view!.gap!.id;

    const stranger = await mandateChain(client, { priced: false });
    expect(
      (await respondToRicsOffer(landlordActor(stranger.landlord), alertId, "yes")).ok,
    ).toBe(false);
    expect(
      (await respondToRicsOffer(landlordActor(chain.landlord), alertId, "yes")).ok,
    ).toBe(true);
    expect(
      await respondToRicsOffer(landlordActor(chain.landlord), alertId, "no"),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await alerts(chain.listingId)).toEqual([
      { gapBasisPoints: 2500, ricsResponse: "WANTED" },
    ]);

    const admin = {
      profileId: chain.admin.profileId,
      legacyUserId: chain.admin.legacyUserId,
    };
    expect((await reviewValuationGapAlert(admin, alertId, "Surveyor booked")).ok).toBe(
      true,
    );
    expect(await reviewValuationGapAlert(admin, alertId, "")).toMatchObject({
      status: 409,
    });
  });
});

describe.skipIf(!hasDb)("price agreement and publishing (brief §4 steps 3 and 5)", () => {
  it("publishes only after the landlord agrees the latest proposed price, at that price", async () => {
    const chain = await mandateChain(client, { priced: false });
    const landlord = landlordActor(chain.landlord);
    const agent = agentActor(chain.agent);
    await setAskingPrice(landlord, chain.listingId, "200000");

    // Nothing to agree before the report; no publishing either.
    expect(
      await agreePrice(landlord, chain.listingId, { reportVersion: 1, priceGBP: "1" }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await publishProject(agent, chain.mandateId, TERMS)).toMatchObject({
      ok: false,
      status: 409,
    });

    // A report without comparables can't be agreed.
    await submitVersion(chain, 1, { comparables: false });
    expect(
      await agreePrice(landlord, chain.listingId, {
        reportVersion: 1,
        priceGBP: "16000000",
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/comparable/) });

    // Version 2 proposes £165,000; agreeing what version 1 showed is refused.
    await submitVersion(chain, 2, { proposedGBP: "16500000" });
    expect(
      await agreePrice(landlord, chain.listingId, {
        reportVersion: 1,
        priceGBP: "16000000",
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/updated the report/) });
    const agreed = await agreePrice(landlord, chain.listingId, {
      reportVersion: 2,
      priceGBP: "16500000",
    });
    expect(agreed.ok).toBe(true);
    expect(
      await agreePrice(landlord, chain.listingId, {
        reportVersion: 2,
        priceGBP: "16500000",
      }),
    ).toMatchObject({ ok: false, status: 409 });
    // The asking price is fixed once a price is agreed.
    expect(await setAskingPrice(landlord, chain.listingId, "210000")).toMatchObject({
      ok: false,
      status: 409,
    });

    // Publishing ignores the purchase amount the form sent: the agreed price.
    const published = await publishProject(agent, chain.mandateId, {
      ...TERMS,
      purchase: "999999",
    });
    expect(published.ok).toBe(true);
    const projectId = published.ok ? published.data.projectId : "";
    const row = await client.query<{ purchaseGBP: string }>(
      `SELECT "purchaseGBP"::text FROM public.investor_projects WHERE id = $1`,
      [projectId],
    );
    expect(row.rows[0].purchaseGBP).toBe("16500000");

    // Editing the terms never changes it either.
    expect(
      (await updateProjectTerms(agent, projectId, { ...TERMS, purchase: "1" })).ok,
    ).toBe(true);
    const after = await client.query<{ purchaseGBP: string }>(
      `SELECT "purchaseGBP"::text FROM public.investor_projects WHERE id = $1`,
      [projectId],
    );
    expect(after.rows[0].purchaseGBP).toBe("16500000");
  });

  it("refuses to publish when the latest report proposes another price or lacks the future vision", async () => {
    const chain = await mandateChain(client, { priced: false });
    const landlord = landlordActor(chain.landlord);
    const agent = agentActor(chain.agent);
    await submitVersion(chain, 1, { futureVision: false });
    expect(
      (
        await agreePrice(landlord, chain.listingId, {
          reportVersion: 1,
          priceGBP: "16000000",
        })
      ).ok,
    ).toBe(true);
    expect(await publishProject(agent, chain.mandateId, TERMS)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/future vision/),
    });

    // Same price in a new version with the future vision: the agreement still holds.
    await submitVersion(chain, 2);
    const view = await priceViewForOwner(landlord, chain.listingId);
    expect(view?.agreement).toMatchObject({ reportVersion: 1, current: true });

    // A different price needs a fresh agreement.
    await submitVersion(chain, 3, { proposedGBP: "17000000" });
    expect((await priceViewForOwner(landlord, chain.listingId))?.agreement?.current).toBe(
      false,
    );
    expect(await publishProject(agent, chain.mandateId, TERMS)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/agree the price/),
    });
  });

  it("keeps agreements append-only in the database", async () => {
    const chain = await mandateChain(client);
    await expect(
      client.query(
        `UPDATE public.listing_price_agreements SET "priceGBP" = 1 WHERE "mandateId" = $1`,
        [chain.mandateId],
      ),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      client.query(`DELETE FROM public.listing_price_agreements WHERE "mandateId" = $1`, [
        chain.mandateId,
      ]),
    ).rejects.toThrow(/cannot be changed/);
  });

  it("rejects an alert at or below its threshold in the database", async () => {
    const chain = await mandateChain(client, { priced: false });
    const reportId = await submitVersion(chain, 1);
    await expect(
      client.query(
        `INSERT INTO public.valuation_gap_alerts (id, "listingId", "reportId", "reportVersion",
           "askingPriceGBP", "valuationGBP", "gapBasisPoints", "thresholdBasisPoints")
         VALUES ($1, $2, $3, 1, 20000000, 18000000, 1000, 1000)`,
        [randomUUID(), chain.listingId, reportId],
      ),
    ).rejects.toThrow(/valuation_gap_alerts_values/);
  });
});
