import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { coInvestorsJoin } from "../helpers/co-investor-fixtures";
import { leadByCompetition } from "../helpers/lead-competition-fixtures";
import {
  mandateChain,
  person,
  retirePeople,
  TERMS,
  type Person,
} from "../helpers/project-fixtures";
import { BID, solicitorMember } from "../helpers/solicitor-competition-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/email/mailer")>();
  const stubbed = Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" && key.startsWith("send")
        ? vi.fn().mockResolvedValue({ sent: true })
        : value,
    ]),
  );
  return stubbed;
});

import { Role } from "@/generated/prisma/enums";
import { sendProjectEmail } from "@/services/email/mailer";
import { renderPdf } from "@/lib/pdf/simplePdf";
import { listAgreements, prepareAgreement } from "@/services/projects/agreements";
import { createPledge } from "@/services/projects/pledges";
import { publishProject } from "@/services/projects/projects";
import {
  endSolicitor,
  getSolicitorProject,
  respondToInstruction,
} from "@/services/projects/solicitors";
import { ledgerView } from "@/services/projects/settlement";
import { worksView } from "@/services/projects/works";
import { uploadFile } from "@/services/uploads/pipeline";
import { scoreCompetition } from "@/services/scoring/engine";
import {
  appointSolicitorWinner,
  confirmedSolicitorFee,
  currentSolicitorRound,
  excludeSolicitorWinner,
  myBidFor,
  overrideSolicitorWinner,
  raiseSolicitorConflict,
  solicitorEntriesFor,
  solicitorInvitations,
  solicitorRoundForParty,
  submitSolicitorBid,
  withdrawSolicitorBid,
} from "@/services/projects/solicitorCompetition";
import { proposeSolicitorFirm } from "@/services/projects/solicitorSelection";

/**
 * Solicitor competition (ADR-099, migration 20261215010000) on the
 * disposable database: invitations to eligible members, sealed bids, fee
 * and reviews with deterministic rotation, conflicts, Admin exclusion,
 * override and appointment through the existing instruction.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

const HOUR = 3_600_000;
const as = (p: Person, role: Role) => ({ ...p, role });
const solicitorActor = (p: Person) => as(p, Role.SOLICITOR);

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

/** A project whose Lead won the Lead competition; its Solicitor round opened at t0. */
async function project(t0 = new Date()) {
  const chain = await mandateChain(client);
  const published = await publishProject(
    as(chain.agent, Role.AGENT),
    chain.mandateId,
    TERMS,
  );
  if (!published.ok) throw new Error(published.error);
  const projectId = published.data.projectId;
  const lead = await leadByCompetition(client, projectId, chain.admin);
  const round = await currentSolicitorRound(projectId, t0);
  if (!round) throw new Error("no solicitor round");
  return { ...chain, projectId, lead, round };
}

async function bidRow(id: string) {
  const { rows } = await client.query(
    `SELECT status::text, "statusReason" FROM public.solicitor_bids WHERE id = $1`,
    [id],
  );
  return rows[0];
}

describe("rotation (pure, Brief §7)", () => {
  it("gives an exact tie to the Solicitor appointed least recently, deterministically", () => {
    const bids = [
      {
        id: "recent",
        solicitorId: "a",
        feeGBP: BigInt(100_000),
        disbursementsGBP: BigInt(0),
      },
      {
        id: "never",
        solicitorId: "b",
        feeGBP: BigInt(100_000),
        disbursementsGBP: BigInt(0),
      },
      {
        id: "older",
        solicitorId: "c",
        feeGBP: BigInt(100_000),
        disbursementsGBP: BigInt(0),
      },
    ];
    const last = new Map([
      ["a", Date.parse("2026-11-01")],
      ["c", Date.parse("2026-01-01")],
    ]);
    const entries = solicitorEntriesFor(bids, new Map(), last);
    for (let i = 0; i < 3; i += 1) {
      const outcome = scoreCompetition(
        "SOLICITOR",
        { fee: 60, reviews: 40 },
        [...entries].reverse(),
      );
      expect(outcome.results.map((r) => r.id)).toEqual(["never", "older", "recent"]);
    }
    // Fee is fee + disbursements; the lower total wins outright.
    const cheaper = solicitorEntriesFor(
      [
        {
          id: "x",
          solicitorId: "a",
          feeGBP: BigInt(90_000),
          disbursementsGBP: BigInt(20_000),
        },
        {
          id: "y",
          solicitorId: "b",
          feeGBP: BigInt(100_000),
          disbursementsGBP: BigInt(0),
        },
      ],
      new Map(),
      new Map(),
    );
    expect(cheaper.map((e) => e.values.fee)).toEqual([110_000, 100_000]);
  });
});

describe.skipIf(!hasDb)("Solicitor competition (Brief §4 step 8)", () => {
  it("invites eligible members only and keeps bids sealed until close", async () => {
    vi.mocked(sendProjectEmail).mockClear();
    const t0 = new Date();
    const chain = await project(t0);
    const admin = chain.admin;
    const eligible = await solicitorMember(client, admin);
    const unsubscribed = await solicitorMember(client, admin, { subscribed: false });
    const wrongWork = await solicitorMember(client, admin, {
      workTypes: ["Probate property"],
    });
    // Members approved after the round opened see it on their dashboard.
    const view = await solicitorInvitations(solicitorActor(eligible));
    expect(view.open.map((o) => o.projectId)).toContain(chain.projectId);
    expect(
      (await solicitorInvitations(solicitorActor(unsubscribed))).open.map(
        (o) => o.projectId,
      ),
    ).not.toContain(chain.projectId);
    expect(
      (await solicitorInvitations(solicitorActor(wrongWork))).open.map(
        (o) => o.projectId,
      ),
    ).not.toContain(chain.projectId);
    expect(
      await submitSolicitorBid(solicitorActor(wrongWork), chain.projectId, BID("1200")),
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      await submitSolicitorBid(solicitorActor(eligible), chain.projectId, {
        ...BID("1200"),
        noConflict: false,
      }),
    ).toMatchObject({ ok: false, status: 400 });

    const sent = await submitSolicitorBid(
      solicitorActor(eligible),
      chain.projectId,
      BID("1200"),
    );
    expect(sent.ok).toBe(true);
    // The Lead and the Agent see a count only.
    const partyView = await solicitorRoundForParty(
      as(chain.lead, Role.INVESTOR),
      chain.projectId,
    );
    expect(partyView).toMatchObject({
      role: "LEAD",
      phase: "open",
      bids: 1,
      winner: null,
    });
    expect(
      await solicitorRoundForParty(as(chain.landlord, Role.LANDLORD), chain.projectId),
    ).toBeNull();

    // A region filter applies once the project's region is known.
    await client.query(
      `UPDATE public.landlord_listings SET region = 'London' WHERE id = $1`,
      [chain.listingId],
    );
    expect(
      (await solicitorInvitations(solicitorActor(eligible))).open.map((o) => o.projectId),
    ).not.toContain(chain.projectId);
    await client.query(
      `UPDATE public.landlord_listings SET region = 'Yorkshire and The Humber' WHERE id = $1`,
      [chain.listingId],
    );
    expect(
      (await solicitorInvitations(solicitorActor(eligible))).open.map((o) => o.projectId),
    ).toContain(chain.projectId);

    // After close the database refuses changes; deletes never.
    const closed = new Date(t0.getTime() + 49 * HOUR);
    const decided = await currentSolicitorRound(chain.projectId, closed);
    expect(decided?.status).toBe("DECIDED");
    const bidId = sent.ok ? sent.data.bidId : "";
    await expect(
      client.query(`UPDATE public.solicitor_bids SET "feeGBP" = 1 WHERE id = $1`, [
        bidId,
      ]),
    ).rejects.toThrow();
    await expect(
      client.query(`DELETE FROM public.solicitor_bids WHERE id = $1`, [bidId]),
    ).rejects.toThrow();
    expect(
      await withdrawSolicitorBid(solicitorActor(eligible), chain.projectId, closed),
    ).toMatchObject({ ok: false, status: 409 });
    // The old Lead choice of firm is retired on competition projects.
    expect(
      await proposeSolicitorFirm(as(chain.lead, Role.INVESTOR), chain.projectId, {
        firmId: eligible.firmId,
        hasLink: false,
      }),
    ).toMatchObject({ ok: false, status: 409 });
  }, 180_000);

  it("ranks by fee, handles a conflict, excludes, overrides and appoints", async () => {
    const t0 = new Date();
    const chain = await project(t0);
    const admin = chain.admin;
    const cheapest = await solicitorMember(client, admin, { firmName: "Cheapest LLP" });
    const middle = await solicitorMember(client, admin, { firmName: "Middle LLP" });
    const dearest = await solicitorMember(client, admin, { firmName: "Dearest LLP" });
    const bids: Record<string, string> = {};
    for (const [who, fee] of [
      [cheapest, "900"],
      [middle, "1100"],
      [dearest, "1500"],
    ] as const) {
      const sent = await submitSolicitorBid(
        solicitorActor(who),
        chain.projectId,
        BID(fee),
      );
      if (!sent.ok) throw new Error(sent.error);
      bids[who.profileId] = sent.data.bidId;
    }
    const closed = new Date(t0.getTime() + 49 * HOUR);
    const round = await currentSolicitorRound(chain.projectId, closed);
    expect(round?.winnerBidId).toBe(bids[cheapest.profileId]);

    // The parties see the chosen firm and its confirmed fee.
    const partyView = await solicitorRoundForParty(
      as(chain.agent, Role.AGENT),
      chain.projectId,
    );
    expect(partyView?.winner).toMatchObject({
      firm: "Cheapest LLP",
      feeGBP: BigInt(90_000),
      disbursementsGBP: BigInt(45_000),
      conflictRaised: false,
    });
    // Each Solicitor sees their own rank only.
    const mine = await solicitorInvitations(solicitorActor(middle));
    expect(mine.mine.find((b) => b.projectId === chain.projectId)?.own).toMatchObject({
      rank: 2,
      entries: 3,
    });

    // The Agent raises a conflict; appointing then needs a reason.
    expect(
      await raiseSolicitorConflict(as(chain.agent, Role.AGENT), chain.projectId, {
        note: "The firm acted for the seller's family last year.",
      }),
    ).toEqual({ ok: true });
    expect(
      await raiseSolicitorConflict(as(chain.lead, Role.INVESTOR), chain.projectId, {
        note: "Second conflict",
      }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await appointSolicitorWinner(admin, chain.projectId, "")).toMatchObject({
      ok: false,
      status: 409,
    });
    // The Admin excludes it: the next-ranked bid wins.
    expect(
      await excludeSolicitorWinner(
        admin,
        chain.projectId,
        "Conflict confirmed with the firm",
      ),
    ).toEqual({ ok: true });
    expect(await bidRow(bids[cheapest.profileId])).toMatchObject({ status: "EXCLUDED" });
    expect((await currentSolicitorRound(chain.projectId, closed))?.winnerBidId).toBe(
      bids[middle.profileId],
    );

    // An Admin with oversight may pick another bid, with a reason.
    expect(
      await overrideSolicitorWinner(
        admin,
        chain.projectId,
        bids[dearest.profileId],
        "The Lead needs a firm with development finance experience.",
      ),
    ).toEqual({ ok: true });
    expect((await currentSolicitorRound(chain.projectId, closed))?.winnerBidId).toBe(
      bids[dearest.profileId],
    );

    // Appoint: the existing instruction opens the workspace once accepted.
    const noPermission = await person(client, "ADMIN", { adminPermissions: [] });
    expect(await appointSolicitorWinner(noPermission, chain.projectId, "")).toMatchObject(
      {
        status: 403,
      },
    );
    expect(await appointSolicitorWinner(admin, chain.projectId, "")).toEqual({
      ok: true,
    });
    const { rows: appointed } = await client.query(
      `SELECT status::text, "profileId", "firmId" FROM public.project_solicitors WHERE "projectId" = $1`,
      [chain.projectId],
    );
    expect(appointed).toEqual([
      { status: "INVITED", profileId: dearest.profileId, firmId: dearest.firmId },
    ]);
    expect(await bidRow(bids[dearest.profileId])).toMatchObject({ status: "APPOINTED" });
    expect(await bidRow(bids[middle.profileId])).toMatchObject({ status: "NOT_CHOSEN" });
    const { rows: ended } = await client.query(
      `SELECT status::text, "endedAt" FROM public.solicitor_competitions WHERE id = $1`,
      [chain.round.id],
    );
    expect(ended[0].status).toBe("APPOINTED");
    expect(await currentSolicitorRound(chain.projectId, closed)).toBeNull();
    // Fee layer 2: the confirmed figures, for the agreement.
    expect(await confirmedSolicitorFee(chain.projectId)).toMatchObject({
      feeGBP: BigInt(150_000),
      disbursementsGBP: BigInt(45_000),
      firm: { name: "Dearest LLP" },
    });
    // An ended round is a record.
    await expect(
      client.query(
        `UPDATE public.solicitor_competitions SET "closesAt" = now() WHERE id = $1`,
        [chain.round.id],
      ),
    ).rejects.toThrow();
    expect(await myBidFor(solicitorActor(middle), chain.projectId)).toBeNull();

    // The winner accepts (the workspace opens) and the confirmed fee is a
    // term of the project agreement (fee layer 2).
    const { rows: invite } = await client.query(
      `SELECT id FROM public.project_solicitors WHERE "projectId" = $1`,
      [chain.projectId],
    );
    const accepted = await respondToInstruction(solicitorActor(dearest), invite[0].id, {
      accept: true,
      reason: "",
      noConflict: true,
      feeQuote: "",
      feeQuoteNote: "",
    });
    expect(accepted).toMatchObject({ ok: true });
    const pledged = await createPledge(
      as(chain.lead, Role.INVESTOR),
      chain.projectId,
      "60000",
      randomUUID(),
    );
    expect(pledged).toMatchObject({ ok: true });
    // ADR-103: the Co-Investor joins this competition-led project by offer.
    await coInvestorsJoin(client, chain.projectId, [
      { amount: "40000", sharePercent: "30" },
    ]);
    const draft = await uploadFile(dearest, {
      bytes: renderPdf([{ text: "Project agreement" }], { title: "Agreement" }),
      declaredType: "application/pdf",
      originalName: "agreement.pdf",
      purpose: "document",
    });
    if (!draft.ok) throw new Error(draft.error);
    const prepared = await prepareAgreement(solicitorActor(dearest), chain.projectId, {
      title: "Joint investment agreement",
      draftFileId: draft.fileId,
      lossAllocation:
        "Losses are shared in proportion to each party's capital contribution.",
    });
    expect(prepared).toEqual({ ok: true, data: expect.anything() });
    const [agreement] =
      (await listAgreements(solicitorActor(dearest), chain.projectId)) ?? [];
    expect(agreement?.solicitorFee).toEqual({
      firm: "Dearest LLP",
      feeGBP: BigInt(150_000),
      disbursementsGBP: BigInt(45_000),
      disbursementsNote: "Searches and Land Registry fees",
    });

    // Brief §4 step 14: once the Admin closes the workspace, the records stay
    // readable for the Solicitor and nothing can be changed.
    const sol = solicitorActor(dearest);
    expect((await getSolicitorProject(sol, chain.projectId))?.readOnly).toBe(false);
    expect(
      await endSolicitor(
        as(admin, Role.ADMIN),
        invite[0].id,
        "Project finished and settled",
      ),
    ).toEqual({ ok: true });
    expect((await getSolicitorProject(sol, chain.projectId))?.readOnly).toBe(true);
    expect((await listAgreements(sol, chain.projectId))?.length).toBe(1);
    expect(await worksView(sol, chain.projectId)).not.toBeNull();
    expect(await ledgerView(sol, chain.projectId)).not.toBeNull();
    const agreementId = prepared.ok ? prepared.data.agreementId : "";
    const { voidAgreement } = await import("@/services/projects/agreements");
    expect(await voidAgreement(sol, agreementId, "Trying after close")).toMatchObject({
      ok: false,
    });
    // Other Solicitors (never appointed here) see nothing.
    expect(await getSolicitorProject(solicitorActor(middle), chain.projectId)).toBeNull();
  }, 180_000);

  it("extends an empty window and refuses rounds without a Lead or with a Solicitor", async () => {
    const t0 = new Date();
    const chain = await project(t0);
    const closed = new Date(t0.getTime() + 49 * HOUR);
    const extended = await currentSolicitorRound(chain.projectId, closed);
    expect(extended?.status).toBe("OPEN");
    expect(extended!.closesAt.getTime()).toBeGreaterThan(closed.getTime());
    // The database refuses a second live round, or one on a project with no Lead.
    await expect(
      client.query(
        `INSERT INTO public.solicitor_competitions (id, "projectId", "opensAt", "closesAt", "settingsVersion")
         VALUES ($1, $2, now(), now() + interval '1 day', 0)`,
        [randomUUID(), chain.projectId],
      ),
    ).rejects.toThrow();
    const bare = await mandateChain(client);
    const published = await publishProject(
      as(bare.agent, Role.AGENT),
      bare.mandateId,
      TERMS,
    );
    if (!published.ok) throw new Error(published.error);
    expect(await currentSolicitorRound(published.data.projectId)).toBeNull();
    await expect(
      client.query(
        `INSERT INTO public.solicitor_competitions (id, "projectId", "opensAt", "closesAt", "settingsVersion")
         VALUES ($1, $2, now(), now() + interval '1 day', 0)`,
        [randomUUID(), published.data.projectId],
      ),
    ).rejects.toThrow();
  }, 180_000);
});
