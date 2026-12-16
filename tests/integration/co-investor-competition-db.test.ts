import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { leadByCompetition } from "../helpers/lead-competition-fixtures";
import {
  mandateChain,
  person,
  retirePeople,
  TERMS,
  type Person,
} from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/email/mailer")>();
  return Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" && key.startsWith("send")
        ? vi.fn().mockResolvedValue({ sent: true })
        : value,
    ]),
  );
});

import { Role } from "@/generated/prisma/enums";
import {
  advanceCoInvestorRounds,
  coInvestorEntriesFor,
  coInvestorRoundForInvestor,
  currentCoInvestorRound,
  excludeCoInvestorOffer,
  fillTopDown,
  submitCoInvestorOffer,
  withdrawCoInvestorOffer,
} from "@/services/projects/coInvestorCompetition";
import { createPledge } from "@/services/projects/pledges";
import { publishProject } from "@/services/projects/projects";

/**
 * The Co-Investor competition (ADR-103, migration 20261216000000; Brief §4
 * step 9, §7): sealed offers, ranked and filled top-down, the last one
 * part-filled; Co-Investors join competition-led projects only by offer.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;
const as = (p: Person, role: Role) => ({ ...p, role });
const inv = (p: Person) => as(p, Role.INVESTOR);

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (!hasDb) return;
  await retirePeople(client);
  await client.end();
});

/** £100,000 to raise; the competition Lead pledges £20,000, leaving £80,000. */
async function raisingProject() {
  const chain = await mandateChain(client);
  const published = await publishProject(
    as(chain.agent, Role.AGENT),
    chain.mandateId,
    TERMS,
  );
  if (!published.ok) throw new Error(published.error);
  const projectId = published.data.projectId;
  const lead = await leadByCompetition(client, projectId, chain.admin);
  const pledged = await createPledge(inv(lead), projectId, "20000", randomUUID());
  if (!pledged.ok) throw new Error(pledged.error);
  return { ...chain, projectId, lead };
}

async function offerRows(projectId: string) {
  const { rows } = await client.query(
    `SELECT "investorId", status::text, "acceptedGBP"::text AS accepted, "pledgeId"
     FROM public.co_investor_offers WHERE "projectId" = $1 ORDER BY "submittedAt"`,
    [projectId],
  );
  return rows;
}

async function liveTotal(projectId: string) {
  const { rows } = await client.query(
    `SELECT COALESCE(sum("amountGBP"), 0)::text AS total FROM public.project_pledges
     WHERE "projectId" = $1 AND status IN ('PLEDGED', 'BINDING')`,
    [projectId],
  );
  return rows[0].total as string;
}

describe("top-down fill (pure)", () => {
  it("fills in rank order, part-fills the last and never passes the target", () => {
    expect(
      fillTopDown(
        [
          { id: "a", amountGBP: BigInt(5_000_000) },
          { id: "b", amountGBP: BigInt(4_000_000) },
          { id: "c", amountGBP: BigInt(1_000_000) },
        ],
        BigInt(8_000_000),
      ),
    ).toEqual([
      { id: "a", acceptedGBP: BigInt(5_000_000) },
      { id: "b", acceptedGBP: BigInt(3_000_000) },
      { id: "c", acceptedGBP: null },
    ]);
  });

  it("scores checked proof of funds and nothing else for it", () => {
    const at = new Date();
    const [checked, none] = coInvestorEntriesFor(
      [
        {
          id: "x",
          investorId: "i",
          amountGBP: BigInt(100),
          shareBasisPoints: 1000,
          proofStatus: "APPROVED",
          submittedAt: at,
        },
        {
          id: "y",
          investorId: "j",
          amountGBP: BigInt(100),
          shareBasisPoints: 1000,
          proofStatus: "PENDING",
          submittedAt: at,
        },
      ],
      new Map(),
    );
    expect(checked.values.proofOfFunds).toBe(100);
    expect(none.values.proofOfFunds).toBeNull();
  });
});

describe.skipIf(!hasDb)("Co-Investor competition (Brief §4 step 9)", () => {
  it("ranks sealed offers and fills the target top-down; joins only by offer", async () => {
    const p = await raisingProject();
    const round = await currentCoInvestorRound(p.projectId);
    expect(round?.status).toBe("OPEN");

    // Direct pledges are refused, by the service and by the database.
    const direct = await person(client, "INVESTOR");
    expect(
      await createPledge(inv(direct), p.projectId, "10000", randomUUID()),
    ).toMatchObject({ ok: false, status: 409 });
    await expect(
      client.query(
        `INSERT INTO public.project_pledges (id, "projectId", "investorId", "amountGBP", "idempotencyKey", "updatedAt")
         VALUES (gen_random_uuid(), $1, $2, 1000000, 'direct-attempt-1', now())`,
        [p.projectId, direct.profileId],
      ),
    ).rejects.toThrow(/Co-Investor round/);

    // Offers: the Lead cannot offer; above what is unfunded is refused.
    expect(
      await submitCoInvestorOffer(inv(p.lead), p.projectId, {
        amount: "10000",
        sharePercent: "10",
      }),
    ).toMatchObject({ ok: false });
    const [big, cheap, dear, late] = await Promise.all(
      [0, 1, 2, 3].map(() => person(client, "INVESTOR")),
    );
    expect(
      await submitCoInvestorOffer(inv(big), p.projectId, {
        amount: "90000",
        sharePercent: "10",
      }),
    ).toMatchObject({ ok: false, status: 409 });
    // big: £50k at 20%; cheap: £40k at 10%; dear: £40k at 40%; late: £10k at 10%.
    for (const [who, amount, share] of [
      [big, "50000", "20"],
      [cheap, "40000", "10"],
      [dear, "40000", "40"],
      [late, "10000", "10"],
    ] as const) {
      expect(
        await submitCoInvestorOffer(inv(who), p.projectId, {
          amount,
          sharePercent: share,
        }),
      ).toMatchObject({ ok: true });
    }
    // A changed offer replaces the first; withdrawing takes it out.
    expect(
      await submitCoInvestorOffer(inv(late), p.projectId, {
        amount: "12000",
        sharePercent: "10",
      }),
    ).toMatchObject({ ok: true });
    expect(await withdrawCoInvestorOffer(inv(late), p.projectId)).toEqual({ ok: true });

    // Sealed: others see the count only.
    const seen = await coInvestorRoundForInvestor(inv(direct), p.projectId);
    expect(seen).toMatchObject({ phase: "open", offerCount: 3, myOffer: null });
    expect(seen?.remainingGBP).toBe(BigInt(8_000_000));

    // Two closes at once decide once.
    const after = new Date(round!.closesAt.getTime() + 60_000);
    await Promise.all([
      currentCoInvestorRound(p.projectId, after),
      currentCoInvestorRound(p.projectId, after),
    ]);
    // Weights 40 amount / 30 share / 20 reviews / 10 proof: big (50k, 20%)
    // scores 40 + 15 + 10 = 65; cheap (40k, 10%) 32 + 30 + 10 = 72; dear
    // (40k, 40%) 32 + 7.5 + 10 = 49.5. Fill £80k: cheap £40k, big £40k of 50k.
    const rows = await offerRows(p.projectId);
    const byInvestor = new Map(rows.map((row) => [row.investorId, row]));
    expect(byInvestor.get(cheap.profileId)).toMatchObject({
      status: "ACCEPTED",
      accepted: "4000000",
    });
    expect(byInvestor.get(big.profileId)).toMatchObject({
      status: "ACCEPTED",
      accepted: "4000000",
    });
    expect(byInvestor.get(dear.profileId)).toMatchObject({
      status: "NOT_CHOSEN",
      accepted: null,
    });
    expect(byInvestor.get(late.profileId)?.status).toBe("WITHDRAWN");
    expect(await liveTotal(p.projectId)).toBe("10000000");
    const { rows: project } = await client.query(
      `SELECT status::text FROM public.investor_projects WHERE id = $1`,
      [p.projectId],
    );
    expect(project[0].status).toBe("FUNDED");

    // Each offerer sees how they were scored; the Lead sees what was accepted, no names.
    const mine = await coInvestorRoundForInvestor(inv(big), p.projectId);
    expect(mine?.myOffer).toMatchObject({
      status: "ACCEPTED",
      acceptedGBP: BigInt(4_000_000),
    });
    expect(mine?.myOffer?.result?.rank).toBe(2);
    const leadView = await coInvestorRoundForInvestor(inv(p.lead), p.projectId);
    expect(leadView?.accepted.map((row) => row.amountGBP)).toEqual([
      BigInt(4_000_000),
      BigInt(4_000_000),
    ]);
    expect(
      JSON.stringify(leadView, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    ).not.toContain(cheap.profileId);

    // The database keeps the record: no edits after the decision.
    await expect(
      client.query(
        `UPDATE public.co_investor_offers SET "acceptedGBP" = 1 WHERE "investorId" = $1`,
        [big.profileId],
      ),
    ).rejects.toThrow();
  }, 240_000);

  it("waits when nobody offered, and refills after an Admin removes an accepted offer", async () => {
    const p = await raisingProject();
    const round = await currentCoInvestorRound(p.projectId);
    const later = new Date(round!.closesAt.getTime() + 60_000);
    const extended = await currentCoInvestorRound(p.projectId, later);
    expect(extended?.id).toBe(round!.id);
    expect(extended!.closesAt.getTime()).toBeGreaterThan(round!.closesAt.getTime());

    const a = await person(client, "INVESTOR");
    expect(
      await submitCoInvestorOffer(inv(a), p.projectId, {
        amount: "30000",
        sharePercent: "15",
      }),
    ).toMatchObject({ ok: true });
    await advanceCoInvestorRounds(new Date(extended!.closesAt.getTime() + 60_000), [
      p.projectId,
    ]);
    let rows = await offerRows(p.projectId);
    expect(rows[0]).toMatchObject({ status: "ACCEPTED", accepted: "3000000" });
    // £50k still unfunded: a new round is open.
    const next = await currentCoInvestorRound(p.projectId);
    expect(next?.id).not.toBe(round!.id);

    // Admin removal: a reason, the right permission, and the pledge goes.
    const { rows: offer } = await client.query(
      `SELECT id FROM public.co_investor_offers WHERE "investorId" = $1`,
      [a.profileId],
    );
    expect(await excludeCoInvestorOffer(p.admin, offer[0].id, "short")).toMatchObject({
      ok: false,
    });
    expect(
      await excludeCoInvestorOffer(p.agent, offer[0].id, "Proof of funds was forged"),
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      await excludeCoInvestorOffer(p.admin, offer[0].id, "Proof of funds was forged"),
    ).toEqual({ ok: true });
    rows = await offerRows(p.projectId);
    expect(rows[0].status).toBe("EXCLUDED");
    expect(await liveTotal(p.projectId)).toBe("2000000");
    const view = await coInvestorRoundForInvestor(
      inv(await person(client, "INVESTOR")),
      p.projectId,
    );
    expect(view?.remainingGBP).toBe(BigInt(8_000_000));
    expect(view?.phase).toBe("open");
  }, 240_000);

  it("leaves legacy projects to direct pledges", async () => {
    const { legacyLead } = await import("../helpers/lead-competition-fixtures");
    const chain = await mandateChain(client);
    const published = await publishProject(
      as(chain.agent, Role.AGENT),
      chain.mandateId,
      TERMS,
    );
    if (!published.ok) throw new Error(published.error);
    const lead = await legacyLead(client, published.data.projectId, chain);
    await createPledge(inv(lead), published.data.projectId, "20000", randomUUID());
    expect(await currentCoInvestorRound(published.data.projectId)).toBeNull();
    const co = await person(client, "INVESTOR");
    expect(
      await createPledge(inv(co), published.data.projectId, "10000", randomUUID()),
    ).toMatchObject({ ok: true });
  }, 180_000);
});
