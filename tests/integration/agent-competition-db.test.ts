import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { authoriseTestAgent, grantAdminPermission } from "../helpers/project-fixtures";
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
import { toLondonLocalInput } from "@/lib/londonTime";
import {
  sendRoundReviewedEmail,
  sendRoundScoredAgentEmail,
  sendRoundScoredLandlordEmail,
  sendShortlistedEmail,
} from "@/services/email/mailer";
import {
  agentRoundsForAdmin,
  competitionForAgent,
  competitionForOwner,
  currentRound,
  overrideAgentRound,
  shortlistAgent,
  SHORTLIST_FIRST_MESSAGE,
} from "@/services/landlord/agentCompetition";
import { chooseAgent } from "@/services/landlord/mandates";
import { getMarketplaceListing, submitProposal } from "@/services/landlord/marketplace";
import { requestVisit } from "@/services/landlord/siteVisits";

/**
 * Developer Brief v3.0 §4 step 2 (ADR-091, ADR-092; migrations
 * 20261207000000 and 20261207010000) against the disposable local Postgres:
 * the whole agent competition through the real services, and the database
 * rules underneath. Rows stay in the throwaway database.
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
  const legacyUserId = `round-${profileId}`;
  const email = `round-${profileId}@proplink.test`;
  await client.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    profileId,
    email,
  ]);
  await client.query(
    `INSERT INTO public."User" (id, email, name, role) VALUES ($1, $2, 'Round Test', $3::"Role")`,
    [legacyUserId, email, role],
  );
  await client.query(
    `UPDATE public.profiles SET role = $2::"Role", "legacyUserId" = $3, name = 'Round Test' WHERE id = $1`,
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
     VALUES ($1, $2, $2, 'APPROVED', 'Round terrace', '12 Mill Lane', 'Leeds', 'LS6 2AB',
       'Full refurbishment', now(), now(), $3, now())`,
    [id, owner.profileId, admin.profileId],
  );
  return id;
}

const asAgent = (agent: Person) => ({ ...agent, role: Role.AGENT });
const asLandlord = (landlord: Person) => ({
  ...landlord,
  role: Role.LANDLORD,
  kycStatus: KycStatus.APPROVED,
});

const offer = (valuation: string, feePercent: string, timelineWeeks: string) => ({
  valuation,
  feeType: "PERCENT",
  feePercent,
  contractMonths: "6",
  timelineWeeks,
  terms: "Full refurbishment managed by us, then sale within six months.",
  pitch: "Twenty years of distressed-property work in Leeds.",
});

function slotInput(): string {
  const day = toLondonLocalInput(new Date(Date.now() + 2 * 86_400_000)).slice(0, 10);
  return `${day}T10:00`;
}

/** Moves the deadline into the past, as if the window had run out. */
const endWindow = (listingId: string) =>
  client.query(
    `UPDATE public.agent_competitions
        SET "opensAt" = now() - interval '2 days', "closesAt" = now() - interval '1 minute'
      WHERE "listingId" = $1 AND "endedAt" IS NULL`,
    [listingId],
  );

describe.skipIf(!hasDb)("agent competition", () => {
  it("runs a round: offer without a visit, score at the deadline, shortlist three, visit, choose", async () => {
    const admin = await person("ADMIN");
    const landlord = await person("LANDLORD");
    const agents = [
      await person("AGENT"),
      await person("AGENT"),
      await person("AGENT"),
      await person("AGENT"),
    ];
    const listingId = await approvedListing(landlord, admin);
    const owner = asLandlord(landlord);

    // The round opens the first time anyone looks, for the default 48 hours.
    const round = await currentRound(listingId);
    // It keeps the settings version in force when it opened.
    const { rows: latest } = await client.query(
      `SELECT coalesce(max(version), 0)::int AS version FROM public.platform_settings_versions`,
    );
    expect(round).toMatchObject({ status: "OPEN" });
    expect(round!.settingsVersion).toBeLessThanOrEqual(latest[0].version);
    expect(round!.closesAt.getTime() - round!.opensAt.getTime()).toBe(48 * 3_600_000);
    expect((await currentRound(listingId))!.id).toBe(round!.id);

    // Offers need no visit, but do need a timeline.
    const terms = [
      offer("160,000", "1.5", "20"),
      offer("165,000", "1.25", "26"),
      offer("158,000", "2", "16"),
      offer("240,000", "3", "52"),
    ];
    const noTimeline = await submitProposal(asAgent(agents[0]), listingId, {
      ...terms[0],
      timelineWeeks: "",
    });
    expect(noTimeline).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Timeline/),
    });
    const proposalIds: string[] = [];
    for (const [index, agent] of agents.entries()) {
      const sent = await submitProposal(asAgent(agent), listingId, terms[index]);
      if (!sent.ok) throw new Error(sent.error);
      proposalIds.push(sent.data.id);
    }

    // While open: a live count for agents, no visits, no choosing.
    expect(await competitionForAgent(agents[0].profileId, listingId)).toMatchObject({
      phase: "open",
      offers: 4,
      shortlisted: false,
      own: null,
    });
    expect(
      await requestVisit(asAgent(agents[0]), listingId, { slots: [slotInput()] }),
    ).toMatchObject({ ok: false, status: 409, error: SHORTLIST_FIRST_MESSAGE });
    expect(await chooseAgent(owner, proposalIds[0])).toMatchObject({
      ok: false,
      error: expect.stringMatching(/once offers close/),
    });
    expect(await shortlistAgent(owner, proposalIds[0])).toMatchObject({ ok: false });
    const provisional = await competitionForOwner(owner, listingId);
    expect(provisional).toMatchObject({ phase: "open", provisional: true, offers: 4 });
    expect(Object.keys(provisional!.scores)).toHaveLength(4);

    // The deadline passes: the next read scores and stores the round.
    await endWindow(listingId);
    const scored = await competitionForOwner(owner, listingId);
    expect(scored).toMatchObject({
      phase: "closed",
      provisional: false,
      shortlistLeft: 3,
    });
    const ranks = proposalIds.map((id) => scored!.scores[id].rank).sort();
    expect(ranks).toEqual([1, 2, 3, 4]);
    // The inflated valuation with the highest fee and longest timeline is last.
    expect(scored!.scores[proposalIds[3]].rank).toBe(4);
    for (const id of proposalIds) {
      expect(scored!.scores[id].total).toBeGreaterThan(0);
      expect(scored!.scores[id].total).toBeLessThanOrEqual(100);
    }
    const { rows: runs } = await client.query(
      `SELECT r.competition::text, r."settingsVersion", jsonb_array_length(r.results) AS n
         FROM public.scoring_runs r
         JOIN public.agent_competitions c ON c."scoringRunId" = r.id
        WHERE c."listingId" = $1`,
      [listingId],
    );
    expect(runs).toEqual([
      { competition: "AGENT", settingsVersion: round!.settingsVersion, n: 4 },
    ]);

    // Scoring happens once; an agent sees only their own result.
    await competitionForOwner(owner, listingId);
    const { rows: runCount } = await client.query(
      `SELECT count(*)::int AS n FROM public.scoring_runs WHERE "contextId" = $1`,
      [round!.id],
    );
    expect(runCount[0].n).toBe(1);
    const mine = await competitionForAgent(agents[1].profileId, listingId);
    expect(mine).toMatchObject({ phase: "closed", own: { entries: 4 } });
    expect(mine!.own!.rank).toBe(scored!.scores[proposalIds[1]].rank);
    expect(JSON.stringify(mine)).not.toContain(proposalIds[0]);

    // No late or edited offers.
    expect(
      await submitProposal(asAgent(agents[0]), listingId, offer("150,000", "1", "10")),
    ).toMatchObject({ ok: false, status: 409 });

    // Shortlist three; the fourth is refused.
    for (const id of proposalIds.slice(0, 3)) {
      expect(await shortlistAgent(owner, id)).toMatchObject({ ok: true });
    }
    expect(await shortlistAgent(owner, proposalIds[0])).toMatchObject({ ok: false });
    expect(await shortlistAgent(owner, proposalIds[3])).toMatchObject({
      ok: false,
      error: expect.stringMatching(/up to 3/),
    });
    expect(await competitionForOwner(owner, listingId)).toMatchObject({
      shortlistLeft: 0,
      shortlisted: expect.arrayContaining(proposalIds.slice(0, 3)),
    });

    // Only shortlisted agents may visit.
    const page = await getMarketplaceListing(asAgent(agents[3]), listingId);
    expect(page.ok && page.data).toMatchObject({
      canPropose: false,
      canRequestVisit: false,
    });
    expect(
      await requestVisit(asAgent(agents[3]), listingId, { slots: [slotInput()] }),
    ).toMatchObject({ ok: false, error: SHORTLIST_FIRST_MESSAGE });
    expect(
      await requestVisit(asAgent(agents[0]), listingId, { slots: [slotInput()] }),
    ).toMatchObject({ ok: true });

    // The Landlord chooses from the shortlist.
    expect(await chooseAgent(owner, proposalIds[3])).toMatchObject({
      ok: false,
      error: expect.stringMatching(/shortlisted/),
    });
    expect(await chooseAgent(owner, proposalIds[1])).toMatchObject({ ok: true });
  });

  it("keeps the round open when nobody has offered by the deadline", async () => {
    const [admin, landlord] = [await person("ADMIN"), await person("LANDLORD")];
    const listingId = await approvedListing(landlord, admin);
    const first = await currentRound(listingId);
    await endWindow(listingId);
    const extended = await currentRound(listingId);
    expect(extended).toMatchObject({ id: first!.id, status: "OPEN" });
    expect(extended!.closesAt.getTime()).toBeGreaterThan(Date.now() + 47 * 3_600_000);
  });

  it("another landlord sees and does nothing on someone else's round", async () => {
    const [admin, landlord, stranger, agent] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("LANDLORD"),
      await person("AGENT"),
    ];
    const listingId = await approvedListing(landlord, admin);
    const sent = await submitProposal(
      asAgent(agent),
      listingId,
      offer("160,000", "1.5", "20"),
    );
    if (!sent.ok) throw new Error(sent.error);
    await endWindow(listingId);
    await currentRound(listingId);
    expect(await competitionForOwner(asLandlord(stranger), listingId)).toBeNull();
    expect(await shortlistAgent(asLandlord(stranger), sent.data.id)).toMatchObject({
      ok: false,
    });
    expect(await chooseAgent(asLandlord(stranger), sent.data.id)).toMatchObject({
      ok: false,
    });
  });
});

describe.skipIf(!hasDb)("agent competition: database rules", () => {
  it("allows one live round per listing and at most three shortlist entries, never removed", async () => {
    const [admin, landlord] = [await person("ADMIN"), await person("LANDLORD")];
    const agents = [
      await person("AGENT"),
      await person("AGENT"),
      await person("AGENT"),
      await person("AGENT"),
    ];
    const listingId = await approvedListing(landlord, admin);
    const round = await currentRound(listingId);
    await expect(
      client.query(
        `INSERT INTO public.agent_competitions (id, "listingId", "closesAt", "settingsVersion")
         VALUES ($1, $2, now() + interval '1 day', 0)`,
        [randomUUID(), listingId],
      ),
    ).rejects.toThrow(/agent_competitions_one_live/);

    const proposalIds: string[] = [];
    for (const [index, agent] of agents.entries()) {
      const sent = await submitProposal(
        asAgent(agent),
        listingId,
        offer(`${160 + index},000`, "1.5", "20"),
      );
      if (!sent.ok) throw new Error(sent.error);
      proposalIds.push(sent.data.id);
    }
    const shortlist = (index: number) =>
      client.query(
        `INSERT INTO public.agent_shortlist_entries ("competitionId", "proposalId", "agentId")
         VALUES ($1, $2, $3)`,
        [round!.id, proposalIds[index], agents[index].profileId],
      );
    // Not before the round is scored.
    await expect(shortlist(0)).rejects.toThrow(/has been scored/);
    await endWindow(listingId);
    await currentRound(listingId);

    // Not for another agent's proposal.
    await expect(
      client.query(
        `INSERT INTO public.agent_shortlist_entries ("competitionId", "proposalId", "agentId")
         VALUES ($1, $2, $3)`,
        [round!.id, proposalIds[0], agents[1].profileId],
      ),
    ).rejects.toThrow(/open proposal from this round/);

    await shortlist(0);
    await shortlist(1);
    await shortlist(2);
    await expect(shortlist(3)).rejects.toThrow(/at most three/);
    await expect(
      client.query(
        `DELETE FROM public.agent_shortlist_entries WHERE "competitionId" = $1`,
        [round!.id],
      ),
    ).rejects.toThrow(/cannot be changed or removed/);
    await expect(
      client.query(
        `UPDATE public.agent_proposals SET "timelineWeeks" = 0 WHERE id = $1`,
        [proposalIds[0]],
      ),
    ).rejects.toThrow(/agent_proposals_timeline/);
  });

  it("keeps a scoring run and the settings history unchangeable", async () => {
    const [admin, landlord, agent] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("AGENT"),
    ];
    const listingId = await approvedListing(landlord, admin);
    const sent = await submitProposal(
      asAgent(agent),
      listingId,
      offer("160,000", "1.5", "20"),
    );
    if (!sent.ok) throw new Error(sent.error);
    await endWindow(listingId);
    const round = await currentRound(listingId);
    const runId = round!.scoringRunId;
    expect(runId).toBeTruthy();

    await expect(
      client.query(`UPDATE public.scoring_runs SET results = '[]'::jsonb WHERE id = $1`, [
        runId,
      ]),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      client.query(`DELETE FROM public.scoring_runs WHERE id = $1`, [runId]),
    ).rejects.toThrow(/append-only/);

    // One override, by an Admin, with every override field set.
    const override = (by: string) =>
      client.query(
        `UPDATE public.scoring_runs
            SET "overrideWinnerEntryId" = $2, "overrideReason" = 'Proof withdrawn',
                "overriddenBy" = $3, "overriddenAt" = now()
          WHERE id = $1`,
        [runId, sent.data.id, by],
      );
    await expect(override(landlord.profileId)).rejects.toThrow(/Only an Admin/);
    await override(admin.profileId);
    await expect(override(admin.profileId)).rejects.toThrow(/overridden once/);

    const { rows } = await client.query(
      `INSERT INTO public.platform_settings_versions (settings, "createdBy")
       VALUES ('{}'::jsonb, $1) RETURNING version`,
      [admin.profileId],
    );
    await expect(
      client.query(
        `UPDATE public.platform_settings_versions SET note = 'edited' WHERE version = $1`,
        [rows[0].version],
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      client.query(`DELETE FROM public.platform_settings_versions WHERE version = $1`, [
        rows[0].version,
      ]),
    ).rejects.toThrow(/append-only/);
  });

  it("emails both sides when scored and on shortlisting; an Admin reviews the top-ranked agent once (ADR-110)", async () => {
    const [admin, landlord, first, second] = [
      await person("ADMIN"),
      await person("LANDLORD"),
      await person("AGENT"),
      await person("AGENT"),
    ];
    await grantAdminPermission(client, admin.profileId, "PROJECT_OVERSIGHT");
    const listingId = await approvedListing(landlord, admin);
    const owner = asLandlord(landlord);
    const ids: string[] = [];
    for (const [agent, terms] of [
      [first, offer("160,000", "1.25", "20")],
      [second, offer("230,000", "3", "50")],
    ] as const) {
      const sent = await submitProposal(asAgent(agent), listingId, terms);
      if (!sent.ok) throw new Error(sent.error);
      ids.push(sent.data.id);
    }
    const emailsTo = (mock: unknown, listing = listingId) =>
      vi
        .mocked(mock as (p: { to: string; listingId: string }) => Promise<void>)
        .mock.calls.map(([p]) => p)
        .filter((p) => p.listingId === listing);

    await endWindow(listingId);
    const round = await currentRound(listingId);
    expect(round?.status).toBe("CLOSED");
    // A second read does not send them again.
    await currentRound(listingId);
    expect(emailsTo(sendRoundScoredLandlordEmail)).toEqual([
      expect.objectContaining({
        to: `round-${landlord.profileId}@proplink.test`,
        offers: 2,
      }),
    ]);
    const agentMails = emailsTo(sendRoundScoredAgentEmail);
    expect(agentMails).toHaveLength(2);
    expect(agentMails.find((m) => m.to.includes(second.profileId))).toMatchObject({
      rank: 2,
      entries: 2,
    });

    const listed = await shortlistAgent(owner, ids[1]);
    expect(listed.ok).toBe(true);
    expect(emailsTo(sendShortlistedEmail)).toEqual([
      expect.objectContaining({ to: `round-${second.profileId}@proplink.test` }),
    ]);

    // The Admin sees the whole scored table.
    const view = (await agentRoundsForAdmin()).find((r) => r.id === round!.id);
    expect(view).toMatchObject({
      phase: "closed",
      offers: 2,
      scoredWinner: ids[0],
      review: null,
    });
    expect(view!.entries.map((e) => [e.proposalId, e.rank, e.shortlisted])).toEqual([
      [ids[0], 1, false],
      [ids[1], 2, true],
    ]);

    const actor = { profileId: admin.profileId, legacyUserId: admin.legacyUserId };
    const reason = "Appeal upheld: the reviews were miscounted.";
    // Not without project oversight; not a short reason.
    const plain = await person("ADMIN");
    expect(
      await overrideAgentRound(
        { profileId: plain.profileId, legacyUserId: plain.legacyUserId },
        round!.id,
        ids[1],
        reason,
      ),
    ).toMatchObject({ ok: false, status: 403 });
    expect(await overrideAgentRound(actor, round!.id, ids[1], "short")).toMatchObject({
      ok: false,
    });
    expect(await overrideAgentRound(actor, round!.id, ids[1], reason)).toEqual({
      ok: true,
    });
    expect(await overrideAgentRound(actor, round!.id, ids[0], reason)).toMatchObject({
      ok: false,
      status: 409,
    });

    expect(await competitionForOwner(owner, listingId)).toMatchObject({
      reviewedPick: ids[1],
    });
    expect(emailsTo(sendRoundReviewedEmail)).toHaveLength(1);
    const reviewed = (await agentRoundsForAdmin()).find((r) => r.id === round!.id);
    expect(reviewed?.review).toMatchObject({ proposalId: ids[1], reason });
    const { rows } = await client.query(
      `SELECT action FROM public."AuditLog" WHERE "entityId" = $1`,
      [round!.scoringRunId],
    );
    expect(rows.map((row) => row.action)).toContain("SCORING_RUN_OVERRIDDEN");
  });
});
