import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  grantAdminPermission,
  mandateChain,
  person,
  retirePeople,
  TERMS,
  type Person,
} from "../helpers/project-fixtures";
import { eligibleLead, proofFile, PROPOSAL } from "../helpers/lead-competition-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  consumeRateLimits: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/services/email/mailer", () => ({
  sendProjectEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/uploads/pipeline", () => ({
  createGrantedDownloadLink: vi.fn(async (_viewer: string, fileId: string) => ({
    ok: true,
    url: `/test-file/${fileId}`,
  })),
  createDownloadLink: vi.fn(async (_actor: unknown, fileId: string) => ({
    ok: true,
    url: `/test-file/${fileId}`,
  })),
}));

import { Role } from "@/generated/prisma/enums";
import { sendProjectEmail } from "@/services/email/mailer";
import { nominateLead } from "@/services/projects/lead";
import {
  advanceLeadCompetitions,
  confirmLead,
  currentLeadRound,
  declineLead,
  decideProof,
  leadEntriesFor,
  leadRoundForAgent,
  leadRoundForInvestor,
  listPendingProofs,
  myLeadProposals,
  openLeadProjects,
  overrideLeadWinner,
  proofLinkForAdmin,
  submitLeadProposal,
  withdrawLeadProposal,
} from "@/services/projects/leadCompetition";
import { getInvestorProject, listInvestorProjects } from "@/services/projects/portal";
import { publishProject } from "@/services/projects/projects";
import { fileAppeal } from "@/services/scoring/runs";

/**
 * Lead Investor competition (ADR-097, migration 20261214040000) on the
 * disposable database: Lead-stage visibility, sealed proposals, proof of
 * funds, ranking, the offer chain (confirm, decline, lapse), Admin override,
 * appeals and the database guards. Time moves through `now` arguments.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

const HOUR = 3_600_000;
const as = (p: Person, role: Role) => ({ ...p, role });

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

/** A published project with its round opened at `t0` (window 72 hours). */
async function project(t0 = new Date()) {
  const chain = await mandateChain(client);
  const published = await publishProject(
    as(chain.agent, Role.AGENT),
    chain.mandateId,
    TERMS,
  );
  if (!published.ok) throw new Error(published.error);
  const projectId = published.data.projectId;
  // publishProject may already have opened the round; open it at t0 otherwise.
  const round = await currentLeadRound(projectId, t0);
  if (!round) throw new Error("no round");
  return { ...chain, projectId, round };
}

async function propose(
  lead: Person,
  projectId: string,
  overrides: Record<string, string> = {},
) {
  const result = await submitLeadProposal(
    as(lead, Role.INVESTOR),
    projectId,
    PROPOSAL(await proofFile(client, lead.profileId), overrides),
  );
  if (!result.ok) throw new Error(result.error);
  return result.data.proposalId;
}

async function proposal(id: string) {
  const { rows } = await client.query(
    `SELECT status, "proofStatus", "statusReason" FROM public.lead_proposals WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function projectRow(projectId: string) {
  const { rows } = await client.query(
    `SELECT status, "leadInvestorId" FROM public.investor_projects WHERE id = $1`,
    [projectId],
  );
  return rows[0];
}

describe("leadEntriesFor (pure)", () => {
  it("gives 60 for checked funds plus 10 per completed lead, capped at 100", () => {
    const entries = leadEntriesFor(
      [
        {
          id: "a",
          investorId: "x",
          coInvestorShareBasisPoints: 6000,
          timelineWeeks: 30,
          submittedAt: new Date(1000),
        },
        {
          id: "b",
          investorId: "y",
          coInvestorShareBasisPoints: 5000,
          timelineWeeks: 20,
          submittedAt: new Date(2000),
        },
      ],
      new Map([["x", { average: 4.5, count: 3 }]]),
      new Map([["y", 7]]),
    );
    expect(entries[0].values).toEqual({
      return: 6000,
      timeline: 30,
      fundsAndRecord: 60,
      reviews: 4.5,
    });
    expect(entries[1].values.fundsAndRecord).toBe(100);
    expect(entries[1].values.reviews).toBeNull();
    expect(entries[0].tieBreak).toBe(1000);
  });
});

describe.skipIf(!hasDb)("Lead-stage visibility (Brief §4 step 6)", () => {
  it("shows the project only to eligible Leads, without Landlord or address", async () => {
    const chain = await project();
    const lead = await eligibleLead(client);
    const coOnly = await person(client, "INVESTOR"); // Co-Investor subscription only
    const noKyc = await person(client, "INVESTOR", { kyc: false });
    await client.query(
      `INSERT INTO public.subscriptions (id, "profileId", audience, interval, provider, "providerSubscriptionId",
         "providerPriceId", status, "currentPeriodEnd", "lastEventAt", "updatedAt")
       VALUES ($1, $2, 'LEAD_INVESTOR', 'MONTH', 'mock', $3, 'price_test', 'ACTIVE', now() + interval '30 days', now(), now())`,
      [randomUUID(), noKyc.profileId, `sub_${noKyc.profileId}_lead`],
    );

    expect(
      await getInvestorProject(as(coOnly, Role.INVESTOR), chain.projectId),
    ).toBeNull();
    expect(
      await getInvestorProject(as(noKyc, Role.INVESTOR), chain.projectId),
    ).toBeNull();
    expect(
      (await listInvestorProjects({}, coOnly.profileId)).map((p) => p.id),
    ).not.toContain(chain.projectId);
    expect((await listInvestorProjects({})).map((p) => p.id)).not.toContain(
      chain.projectId,
    );

    const view = await getInvestorProject(as(lead, Role.INVESTOR), chain.projectId);
    expect(view).not.toBeNull();
    expect(view?.property.landlordName).toBeNull();
    expect(view?.property.location).not.toContain("1 Secret Street");
    expect((await listInvestorProjects({}, lead.profileId)).map((p) => p.id)).toContain(
      chain.projectId,
    );
    expect((await openLeadProjects(as(lead, Role.INVESTOR))).map((p) => p.id)).toContain(
      chain.projectId,
    );
    expect(await openLeadProjects(as(coOnly, Role.INVESTOR))).toEqual([]);

    // Agent nomination is retired for competition projects.
    expect(
      await nominateLead(as(chain.agent, Role.AGENT), chain.projectId, lead.profileId),
    ).toMatchObject({ ok: false, status: 409 });

    // Proposing needs the same eligibility.
    expect(
      await submitLeadProposal(
        as(coOnly, Role.INVESTOR),
        chain.projectId,
        PROPOSAL(await proofFile(client, coOnly.profileId)),
      ),
    ).toMatchObject({ ok: false, status: 403 });
  }, 120_000);
});

describe.skipIf(!hasDb)("sealed proposals (Brief §7)", () => {
  it("hides every proposal until close and refuses late changes", async () => {
    const t0 = new Date();
    const chain = await project(t0);
    const a = await eligibleLead(client);
    const b = await eligibleLead(client);
    const idA = await propose(a, chain.projectId);
    await propose(b, chain.projectId, { budget: "50000" });

    // Changing one's own proposal keeps one row and its checked proof status.
    const again = await submitLeadProposal(
      as(a, Role.INVESTOR),
      chain.projectId,
      PROPOSAL(await proofFile(client, a.profileId), { timelineWeeks: "30" }),
    );
    expect(again).toMatchObject({ ok: true, data: { proposalId: idA } });

    // Another Lead sees the count and their own proposal only.
    const viewB = await leadRoundForInvestor(as(b, Role.INVESTOR), chain.projectId);
    expect(viewB?.proposals).toBe(2);
    expect(viewB?.mine?.budgetGBP).toBe(BigInt(5_000_000));
    expect(
      JSON.stringify(viewB, (_k, v) => (typeof v === "bigint" ? "" : v)),
    ).not.toContain(idA);
    // The Agent sees the count only.
    const agentView = await leadRoundForAgent(
      as(chain.agent, Role.AGENT),
      chain.projectId,
    );
    expect(agentView).toMatchObject({ phase: "open", proposals: 2, ranked: [] });
    // The Landlord and other Agents see nothing.
    expect(
      await leadRoundForAgent(as(chain.landlord, Role.LANDLORD), chain.projectId),
    ).toBeNull();
    const otherAgent = await person(client, "AGENT");
    expect(
      await leadRoundForAgent(as(otherAgent, Role.AGENT), chain.projectId),
    ).toBeNull();

    // After close: the service and the database refuse changes.
    const later = new Date(t0.getTime() + 73 * HOUR);
    expect(
      await submitLeadProposal(
        as(a, Role.INVESTOR),
        chain.projectId,
        PROPOSAL(await proofFile(client, a.profileId)),
        later,
      ),
    ).toMatchObject({ ok: false, status: 409 });
    expect(
      await withdrawLeadProposal(as(b, Role.INVESTOR), chain.projectId, later),
    ).toMatchObject({ ok: false, status: 409 });
    await expect(
      client.query(`UPDATE public.lead_proposals SET "timelineWeeks" = 2 WHERE id = $1`, [
        idA,
      ]),
    ).rejects.toThrow();
    const late = await eligibleLead(client);
    const lateFile = await proofFile(client, late.profileId);
    await expect(
      client.query(
        `INSERT INTO public.lead_proposals (id, "competitionId", "projectId", "investorId", plan, "budgetGBP",
           "timelineWeeks", "coInvestorShareBasisPoints", "proofFileId", "updatedAt")
         VALUES ($1, $2, $3, $4, repeat('p', 30), 100000, 10, 5000, $5, now())`,
        [randomUUID(), chain.round.id, chain.projectId, late.profileId, lateFile],
      ),
    ).rejects.toThrow();
    // No deletes, ever.
    await expect(
      client.query(`DELETE FROM public.lead_proposals WHERE id = $1`, [idA]),
    ).rejects.toThrow();
  }, 120_000);

  it("refuses at the database: unverified investors, someone else's file, non-Admin proof checks", async () => {
    const chain = await project();
    const lead = await eligibleLead(client);
    const noKyc = await person(client, "INVESTOR", { kyc: false });
    const ownFile = await proofFile(client, noKyc.profileId);
    const insert = (investorId: string, fileId: string) =>
      client.query(
        `INSERT INTO public.lead_proposals (id, "competitionId", "projectId", "investorId", plan, "budgetGBP",
           "timelineWeeks", "coInvestorShareBasisPoints", "proofFileId", "updatedAt")
         VALUES ($1, $2, $3, $4, repeat('p', 30), 100000, 10, 5000, $5, now())`,
        [randomUUID(), chain.round.id, chain.projectId, investorId, fileId],
      );
    await expect(insert(noKyc.profileId, ownFile)).rejects.toThrow();
    await expect(insert(lead.profileId, ownFile)).rejects.toThrow();
    const id = await propose(lead, chain.projectId);
    await expect(
      client.query(
        `UPDATE public.lead_proposals SET "proofStatus" = 'APPROVED', "proofDecidedBy" = $2,
           "proofDecidedAt" = now() WHERE id = $1`,
        [id, chain.agent.profileId],
      ),
    ).rejects.toThrow();
    // Offering needs a checked proof.
    await expect(
      client.query(`UPDATE public.lead_proposals SET status = 'OFFERED' WHERE id = $1`, [
        id,
      ]),
    ).rejects.toThrow();
  }, 120_000);
});

describe.skipIf(!hasDb)("ranking and the offer (Brief §7, §8)", () => {
  it("waits for proof checks, excludes rejected funds, offers the best, confirms", async () => {
    const t0 = new Date();
    const chain = await project(t0);
    const best = await eligibleLead(client);
    const second = await eligibleLead(client);
    const rejected = await eligibleLead(client);
    const idBest = await propose(best, chain.projectId, { coInvestorSharePercent: "70" });
    const idSecond = await propose(second, chain.projectId, {
      coInvestorSharePercent: "50",
    });
    const idRejected = await propose(rejected, chain.projectId, {
      coInvestorSharePercent: "90",
    });

    // Admin queue: only VERIFICATION holders.
    const verifier = await person(client, "ADMIN", { adminPermissions: [] });
    expect(await decideProof(verifier, idBest, { approve: true })).toMatchObject({
      ok: false,
      status: 403,
    });
    await grantAdminPermission(client, verifier.profileId, "VERIFICATION");
    expect((await listPendingProofs()).map((p) => p.id)).toEqual(
      expect.arrayContaining([idBest, idSecond, idRejected]),
    );
    expect(await proofLinkForAdmin(verifier, idBest)).toMatchObject({ ok: true });
    expect(await decideProof(verifier, idBest, { approve: true })).toEqual({ ok: true });
    expect(await decideProof(verifier, idBest, { approve: true })).toMatchObject({
      status: 409,
    });
    expect(await decideProof(verifier, idRejected, { approve: false })).toMatchObject({
      ok: false,
    }); // a reason is needed

    // Closed, but one proof is unchecked: the round waits for it.
    const closed = new Date(t0.getTime() + 73 * HOUR);
    const waiting = await currentLeadRound(chain.projectId, closed);
    expect(waiting?.status).toBe("CHECKING_FUNDS");
    expect(
      await decideProof(
        verifier,
        idRejected,
        {
          approve: false,
          reason: "Bank letter is out of date",
        },
        closed,
      ),
    ).toEqual({ ok: true });
    expect(await decideProof(verifier, idSecond, { approve: true }, closed)).toEqual({
      ok: true,
    });

    const offering = await currentLeadRound(chain.projectId, closed);
    expect(offering).toMatchObject({ status: "OFFERING", offeredProposalId: idBest });
    expect(await proposal(idRejected)).toMatchObject({ status: "EXCLUDED" });

    // Each member sees their own result only; the Agent sees anonymous rankings.
    const mine = await leadRoundForInvestor(as(second, Role.INVESTOR), chain.projectId);
    expect(mine?.own).toMatchObject({ rank: 2, won: false });
    expect(mine?.offerExpiresAt).toBeNull();
    const winnerView = await leadRoundForInvestor(
      as(best, Role.INVESTOR),
      chain.projectId,
    );
    expect(winnerView?.offerExpiresAt).not.toBeNull();
    const agentView = await leadRoundForAgent(
      as(chain.agent, Role.AGENT),
      chain.projectId,
    );
    expect(agentView?.ranked.map((r) => r.label)).toEqual(["Proposal 1", "Proposal 2"]);
    expect(
      JSON.stringify(agentView, (_k, v) => (typeof v === "bigint" ? "" : v)),
    ).not.toContain(best.profileId);
    expect((await myLeadProposals(as(second, Role.INVESTOR)))[0]).toMatchObject({
      rank: 2,
      entries: 2,
    });

    // The loser may appeal their own result.
    const appeal = await fileAppeal(second.profileId, mine!.own!.runId, {
      reason: "My timeline was shorter and I have more completed projects.",
    });
    expect(appeal.ok).toBe(true);

    // Only the offered Lead confirms.
    expect(
      await confirmLead(as(second, Role.INVESTOR), chain.projectId, closed),
    ).toMatchObject({
      ok: false,
      status: 409,
    });
    vi.mocked(sendProjectEmail).mockClear();
    expect(await confirmLead(as(best, Role.INVESTOR), chain.projectId, closed)).toEqual({
      ok: true,
    });
    expect(await projectRow(chain.projectId)).toEqual({
      status: "OPEN_FOR_INVESTMENT",
      leadInvestorId: best.profileId,
    });
    const notices = vi.mocked(sendProjectEmail).mock.calls.map(([p]) => p.notice);
    expect(notices).toEqual(
      expect.arrayContaining(["lead_confirmed_agent", "lead_not_chosen"]),
    );
    // The project has left the Lead stage: Co-Investors see it now.
    const coOnly = await person(client, "INVESTOR");
    expect(
      await getInvestorProject(as(coOnly, Role.INVESTOR), chain.projectId),
    ).not.toBeNull();
    // A decided round is frozen.
    await expect(
      client.query(
        `UPDATE public.lead_competitions SET "closesAt" = now() WHERE id = $1`,
        [chain.round.id],
      ),
    ).rejects.toThrow();
  }, 180_000);

  it("passes the offer down on decline and lapse; ends and reopens when none is left", async () => {
    const t0 = new Date();
    const chain = await project(t0);
    const admin = chain.admin;
    const first = await eligibleLead(client);
    const second = await eligibleLead(client);
    const id1 = await propose(first, chain.projectId, { coInvestorSharePercent: "80" });
    const id2 = await propose(second, chain.projectId, { coInvestorSharePercent: "40" });
    await decideProof(admin, id1, { approve: true });
    await decideProof(admin, id2, { approve: true });

    const closed = new Date(t0.getTime() + 73 * HOUR);
    expect((await currentLeadRound(chain.projectId, closed))?.offeredProposalId).toBe(
      id1,
    );
    expect(await declineLead(as(first, Role.INVESTOR), chain.projectId, closed)).toEqual({
      ok: true,
    });
    expect(await proposal(id1)).toMatchObject({ status: "DECLINED" });
    expect((await currentLeadRound(chain.projectId, closed))?.offeredProposalId).toBe(
      id2,
    );

    // The second offer lapses after 24 hours; the scheduled job moves it on.
    const lapsed = new Date(closed.getTime() + 25 * HOUR);
    const job = await advanceLeadCompetitions(lapsed, { projectIds: [chain.projectId] });
    expect(job.due).toBeGreaterThanOrEqual(1);
    expect(await proposal(id2)).toMatchObject({ status: "LAPSED" });
    const { rows } = await client.query(
      `SELECT status, "endedAt" FROM public.lead_competitions WHERE id = $1`,
      [chain.round.id],
    );
    expect(rows[0].status).toBe("FAILED");
    expect(rows[0].endedAt).not.toBeNull();
    expect(
      await confirmLead(as(second, Role.INVESTOR), chain.projectId, lapsed),
    ).toMatchObject({
      ok: false,
    });

    // A new round opens for the project.
    const fresh = await currentLeadRound(chain.projectId, lapsed);
    expect(fresh?.status).toBe("OPEN");
    expect(fresh?.id).not.toBe(chain.round.id);
    expect(await projectRow(chain.projectId)).toMatchObject({ status: "PUBLISHED" });
  }, 180_000);

  it("extends an empty window and lets an Admin override the winner with a reason", async () => {
    const t0 = new Date();
    const chain = await project(t0);
    const closed = new Date(t0.getTime() + 73 * HOUR);
    // Nobody proposed: the window extends.
    const extended = await currentLeadRound(chain.projectId, closed);
    expect(extended?.status).toBe("OPEN");
    expect(extended!.closesAt.getTime()).toBeGreaterThan(closed.getTime());

    const top = await eligibleLead(client);
    const chosen = await eligibleLead(client);
    const idTop = await propose(top, chain.projectId, { coInvestorSharePercent: "75" });
    const idChosen = await propose(chosen, chain.projectId, {
      coInvestorSharePercent: "45",
    });
    await decideProof(chain.admin, idTop, { approve: true });
    await decideProof(chain.admin, idChosen, { approve: true });
    const afterExtension = new Date(extended!.closesAt.getTime() + HOUR);
    expect(
      (await currentLeadRound(chain.projectId, afterExtension))?.offeredProposalId,
    ).toBe(idTop);

    const noOversight = await person(client, "ADMIN", { adminPermissions: [] });
    expect(
      await overrideLeadWinner(
        noOversight,
        chain.projectId,
        idChosen,
        "x".repeat(30),
        afterExtension,
      ),
    ).toMatchObject({ status: 403 });
    expect(
      await overrideLeadWinner(
        chain.admin,
        chain.projectId,
        idChosen,
        "The top proposal's plan relies on planning permission it does not have.",
        afterExtension,
      ),
    ).toEqual({ ok: true });
    expect(
      (await currentLeadRound(chain.projectId, afterExtension))?.offeredProposalId,
    ).toBe(idChosen);
    expect(await proposal(idTop)).toMatchObject({ status: "SUBMITTED" });
    const { rows } = await client.query(
      `SELECT r."overrideWinnerEntryId", r."overrideReason" FROM public.scoring_runs r
       JOIN public.lead_competitions c ON c."scoringRunId" = r.id WHERE c.id = $1`,
      [chain.round.id],
    );
    expect(rows[0].overrideWinnerEntryId).toBe(idChosen);
    expect(
      await confirmLead(as(chosen, Role.INVESTOR), chain.projectId, afterExtension),
    ).toEqual({
      ok: true,
    });
  }, 180_000);
});
