import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { as } from "../helpers/project-flow";
import { person, retirePeople } from "../helpers/project-fixtures";
import { soldProject } from "../helpers/sold-project";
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
import { reportSubject, resolveCase, closeOrReopenCase } from "@/services/admin/cases";
import { MockAiProvider, setAiProviderForTests } from "@/services/ai";
import { sendProjectEmail } from "@/services/email/mailer";
import { applyPenalties, penalisedProfiles } from "@/services/reputation/complaints";
import { coInvestorReturns } from "@/services/reputation/returns";
import {
  achievementsFor,
  badgesFor,
  monthlyLeaderboard,
  reconcileBadges,
} from "@/services/reputation/standing";
import { settleProject } from "@/services/projects/settlement";
import { decideReviewAppeal, fileReviewAppeal } from "@/services/reviews/appeals";
import {
  moderateReview,
  reviewOpportunities,
  submitReview,
} from "@/services/reviews/reviews";
import {
  getPlatformSettings,
  updatePlatformSettings,
} from "@/services/scoring/platformSettings";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";
import { MemoryObjectStore } from "@/services/uploads/objectStore";
import { setUploadBackendsForTests } from "@/services/uploads/pipeline";
import { MockMalwareScanner } from "@/services/uploads/scanner";

/**
 * V3-5 tasks 3-9 (ADR-104, migration 20261217000000): reviews for every
 * project pair with AI assistance and one appeal, upheld complaints that
 * penalise and remove badges, badges from system data, leaderboards that
 * never show private details, and expected-versus-actual returns.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  setUploadBackendsForTests(new MemoryObjectStore(), new MockMalwareScanner());
  setAiProviderForTests(new MockAiProvider());
});

afterAll(async () => {
  setAiProviderForTests(undefined);
  setUploadBackendsForTests(null, null);
  if (!hasDb) return;
  await retirePeople(client);
  await client.end();
});

const admin = (p: { admin: Parameters<typeof as>[0] }) => as(p.admin, Role.ADMIN);

const opportunityKeys = async (actor: Parameters<typeof reviewOpportunities>[0]) =>
  (await reviewOpportunities(actor))
    .map((row) => `${row.subjectRole}:${row.subjectId}`)
    .sort();

describe.skipIf(!hasDb)("reputation (Brief §5, §7, §10)", () => {
  it("asks every project pair for reviews; the AI advises; one appeal each", async () => {
    const p = await soldProject(client);
    const agent = as(p.agent, Role.AGENT);
    const lead = as(p.lead, Role.INVESTOR);
    const co = as(p.co, Role.INVESTOR);
    const solicitor = as(p.solicitor, Role.SOLICITOR);

    // Requested automatically at completion.
    expect(vi.mocked(sendProjectEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ notice: "review_requested" }),
    );

    // Every pair of Brief §10, mirrored by the database.
    expect(await opportunityKeys(agent)).toEqual(
      [
        `Lead Investor:${p.lead.profileId}`,
        `Co-Investor:${p.co.profileId}`,
        `Solicitor:${p.solicitor.profileId}`,
      ].sort(),
    );
    expect(await opportunityKeys(lead)).toEqual(
      [`Agent:${p.agent.profileId}`, `Solicitor:${p.solicitor.profileId}`].sort(),
    );
    expect(await opportunityKeys(co)).toEqual(
      [
        `Agent:${p.agent.profileId}`,
        `Lead Investor:${p.lead.profileId}`,
        `Solicitor:${p.solicitor.profileId}`,
      ].sort(),
    );
    expect(await opportunityKeys(solicitor)).toEqual(
      [
        `Agent:${p.agent.profileId}`,
        `Lead Investor:${p.lead.profileId}`,
        `Co-Investor:${p.co.profileId}`,
      ].sort(),
    );
    // Investor privacy: no Lead name for the Co-Investor; an alias for the Agent.
    const forCo = await reviewOpportunities(co);
    expect(forCo.find((row) => row.subjectId === p.lead.profileId)?.subjectName).toBe(
      "Lead Investor",
    );
    const forAgent = await reviewOpportunities(agent);
    expect(forAgent.find((row) => row.subjectId === p.co.profileId)?.subjectName).toMatch(
      /^Co-investor [0-9A-Z]{5}$/,
    );
    // Not a pair: the Lead does not review a Co-Investor.
    expect(
      await submitReview(lead, {
        contextType: "PROJECT",
        contextId: p.projectId,
        subjectId: p.co.profileId,
        rating: "4",
        body: "Worked well with this investor throughout.",
      }),
    ).toMatchObject({ ok: false, status: 403 });

    // The AI check: abuse flagged, a suggested score, recorded once.
    const abusive = await submitReview(solicitor, {
      contextType: "PROJECT",
      contextId: p.projectId,
      subjectId: p.co.profileId,
      rating: "5",
      body: "This investor is a crook and was slow and rude.",
    });
    if (!abusive.ok) throw new Error(abusive.error);
    const { rows: checked } = await client.query(
      `SELECT "aiAbuse", "aiSuggestedRating", "aiSummary" FROM public.reviews WHERE id = $1`,
      [abusive.data.id],
    );
    expect(checked[0]).toMatchObject({ aiAbuse: true, aiSuggestedRating: 1 });
    await expect(
      client.query(`UPDATE public.reviews SET "aiSummary" = 'changed' WHERE id = $1`, [
        abusive.data.id,
      ]),
    ).rejects.toThrow(/recorded once/);

    // Appeal by the member a published review is about: upheld → hidden.
    const praise = await submitReview(agent, {
      contextType: "PROJECT",
      contextId: p.projectId,
      subjectId: p.lead.profileId,
      rating: "2",
      body: "The Lead was late with every decision on the works.",
    });
    if (!praise.ok) throw new Error(praise.error);
    expect(await moderateReview(admin(p), praise.data.id, "publish")).toEqual({
      ok: true,
    });
    expect(
      await fileReviewAppeal(co, praise.data.id, "This is not my review at all."),
    ).toMatchObject({
      ok: false,
      status: 403,
    });
    const appeal = await fileReviewAppeal(
      lead,
      praise.data.id,
      "Every decision was made on time; the minutes show it.",
    );
    if (!appeal.ok) throw new Error(appeal.error);
    expect(
      await fileReviewAppeal(lead, praise.data.id, "Trying a second appeal here."),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await decideReviewAppeal(agent, appeal.data.id, true, "No")).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(
      await decideReviewAppeal(
        admin(p),
        appeal.data.id,
        true,
        "Minutes confirm the dates",
      ),
    ).toEqual({ ok: true });
    const { rows: hidden } = await client.query(
      `SELECT status::text FROM public.reviews WHERE id = $1`,
      [praise.data.id],
    );
    expect(hidden[0].status).toBe("HIDDEN");
    expect(
      await decideReviewAppeal(admin(p), appeal.data.id, false, "Second decision"),
    ).toMatchObject({ ok: false, status: 409 });

    // Appeal by the author of a rejected review: upheld → published.
    const fair = await submitReview(co, {
      contextType: "PROJECT",
      contextId: p.projectId,
      subjectId: p.agent.profileId,
      rating: "3",
      body: "Sale took longer than planned but updates were regular.",
    });
    if (!fair.ok) throw new Error(fair.error);
    await moderateReview(admin(p), fair.data.id, "reject", "Looks off-topic");
    const second = await fileReviewAppeal(
      co,
      fair.data.id,
      "It describes the sale, which is the agent's job.",
    );
    if (!second.ok) throw new Error(second.error);
    expect(
      await decideReviewAppeal(admin(p), second.data.id, true, "Fair and on topic"),
    ).toEqual({ ok: true });
    const { rows: published } = await client.query(
      `SELECT status::text FROM public.reviews WHERE id = $1`,
      [fair.data.id],
    );
    expect(published[0].status).toBe("PUBLISHED");
    // Without an upheld appeal the database refuses REJECTED → PUBLISHED.
    await moderateReview(admin(p), abusive.data.id, "reject", "Insulting language");
    await expect(
      client.query(
        `UPDATE public.reviews SET status = 'PUBLISHED', "moderatedBy" = $2 WHERE id = $1`,
        [abusive.data.id, p.admin.profileId],
      ),
    ).rejects.toThrow(/cannot move/);
  }, 300_000);

  it("awards badges from data, and an upheld complaint penalises and removes them", async () => {
    const before = await getPlatformSettings();
    const relaxed = {
      ...before.settings,
      badges: { ...before.settings.badges, topRatedMinReviews: 1, topRatedMinTenths: 45 },
    };
    const set = await updatePlatformSettings(p0Admin(), relaxed, "reputation test");
    expect(set.ok).toBe(true);
    try {
      const p = await soldProject(client);
      const lead = as(p.lead, Role.INVESTOR);
      const review = await submitReview(lead, {
        contextType: "PROJECT",
        contextId: p.projectId,
        subjectId: p.agent.profileId,
        rating: "5",
        body: "Excellent, professional and quick from start to sale.",
      });
      if (!review.ok) throw new Error(review.error);
      await moderateReview(admin(p), review.data.id, "publish");

      const now = new Date("2027-04-10T12:00:00Z");
      await reconcileBadges(now);
      const kinds = async (id: string) =>
        ((await badgesFor([id])).get(id) ?? []).map((b) => `${b.kind}:${b.level}`).sort();
      const agentBadges = await kinds(p.agent.profileId);
      expect(agentBadges).toEqual(
        expect.arrayContaining(["MILESTONE:1", "TOP_RATED:0", "FAST_FINISHER:0"]),
      );
      // Monthly Top for March 2027 (the sale month).
      expect(agentBadges).toContain("MONTHLY_TOP_10:202703");
      expect(await kinds(p.co.profileId)).toEqual(["MILESTONE:1"]);
      const achieved = await achievementsFor(p.agent.profileId, Role.AGENT, now);
      expect(achieved.completed).toBe(1);
      expect(achieved.ranks[1]?.rank).not.toBeNull();

      // Leaderboards: no email, phone or Lead name.
      const leads = await monthlyLeaderboard("LEAD_INVESTOR", new Date("2027-03-15"), {
        now,
      });
      const mine = leads.find((row) => row.profileId === p.lead.profileId);
      expect(mine).toBeDefined();
      expect(mine?.label).toMatch(/^(Investor PL-[0-9A-Z]{8}|Private investor)$/);
      const { rows: names } = await client.query(
        `SELECT p.name, u.email FROM public.profiles p JOIN public."User" u ON u.id = p."legacyUserId" WHERE p.id = $1`,
        [p.lead.profileId],
      );
      const board = JSON.stringify(leads);
      if (names[0]?.name) expect(board).not.toContain(names[0].name);
      expect(board).not.toContain(names[0]?.email ?? "@");

      // A complaint about the Agent, upheld.
      const reported = await reportSubject(lead, {
        subjectType: "USER",
        subjectId: p.agent.profileId,
        reason: "The agent kept the buyer's deposit details from us.",
      });
      if (!reported.ok) throw new Error("report failed");
      expect(
        await resolveCase(admin(p), reported.caseId, "Looked into it"),
      ).toMatchObject({
        ok: false,
      });
      expect(
        await resolveCase(admin(p), reported.caseId, "Agent withheld details", "UPHELD"),
      ).toEqual({ ok: true });
      expect(await penalisedProfiles([p.agent.profileId], now)).toEqual(
        new Set([p.agent.profileId]),
      );
      const [marked] = await applyPenalties(
        [{ id: "x", ownerId: p.agent.profileId, values: {}, penalised: false }],
        now,
      );
      expect(marked?.penalised).toBe(true);
      await reconcileBadges(now);
      expect(await kinds(p.agent.profileId)).toEqual(["MILESTONE:1"]);
      const { rows: revoked } = await client.query(
        `SELECT kind::text, "revokedReason" FROM public.member_badges
         WHERE "profileId" = $1 AND "revokedAt" IS NOT NULL ORDER BY kind`,
        [p.agent.profileId],
      );
      expect(revoked.map((row) => row.kind)).toEqual(
        expect.arrayContaining(["TOP_RATED", "FAST_FINISHER", "MONTHLY_TOP_10"]),
      );
      expect(revoked.every((row) => row.revokedReason === "An upheld complaint")).toBe(
        true,
      );
      const agents = await monthlyLeaderboard("AGENT", new Date("2027-03-15"), { now });
      expect(agents.some((row) => row.profileId === p.agent.profileId)).toBe(false);

      // Reopening clears the outcome; the badges come back as new awards.
      expect(await closeOrReopenCase(admin(p), reported.caseId, false)).toEqual({
        ok: true,
      });
      await reconcileBadges(now);
      expect(await kinds(p.agent.profileId)).toEqual(
        expect.arrayContaining(["TOP_RATED:0", "FAST_FINISHER:0"]),
      );

      // Badges are kept: no deletes, no edits.
      await expect(
        client.query(`DELETE FROM public.member_badges WHERE "profileId" = $1`, [
          p.agent.profileId,
        ]),
      ).rejects.toThrow(/kept/);

      // Expected versus actual: the settled profit share shows; forecasts are
      // hidden while financial promotions are not reviewed.
      const unsettled = (await coInvestorReturns(p.co.profileId)).find(
        (r) => r.projectId === p.projectId,
      );
      expect(unsettled).toMatchObject({ forecastProfitGBP: null, actualProfitGBP: null });
      expect(
        await settleProject(as(p.solicitor, Role.SOLICITOR), p.projectId),
      ).toMatchObject({
        ok: true,
      });
      const { rows: profit } = await client.query(
        `SELECT COALESCE(sum("amountGBP"), 0)::text AS total FROM public.distribution_ledger
         WHERE "projectId" = $1 AND "partyId" = $2 AND "entryType" <> 'CAPITAL_RETURN'`,
        [p.projectId, p.co.profileId],
      );
      const settled = (await coInvestorReturns(p.co.profileId)).find(
        (r) => r.projectId === p.projectId,
      );
      expect(settled?.forecastProfitGBP).toBeNull();
      expect(settled?.actualProfitGBP?.toString()).toBe(profit[0].total);
      expect(settled?.actualMonths).toBeGreaterThan(0);
    } finally {
      await updatePlatformSettings(
        p0Admin(),
        { ...before.settings, badges: DEFAULT_PLATFORM_SETTINGS.badges },
        "reputation test: restore",
      );
    }
  }, 300_000);
});

let settingsAdmin: { profileId: string; legacyUserId: string } | null = null;
function p0Admin() {
  if (!settingsAdmin) throw new Error("settings admin not ready");
  return settingsAdmin;
}
beforeAll(async () => {
  if (!hasDb) return;
  const admin = await person(client, "ADMIN");
  settingsAdmin = { profileId: admin.profileId, legacyUserId: admin.legacyUserId };
});
