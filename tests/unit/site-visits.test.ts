import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// ADR-092: these tests cover listings on the earlier visit-first rules
// (a LEGACY round). Competition rounds are in agent-competition.test.ts.
vi.mock("@/services/landlord/agentCompetition", () => ({
  proposalGate: vi.fn(async () => ({ ok: true, mode: "legacy" })),
  visitGateMessage: vi.fn(async () => null),
  chooseGateMessage: vi.fn(async () => null),
  competitionForAgent: vi.fn(async () => null),
}));
vi.mock("@/lib/db", () => {
  const db = {
    siteVisit: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    siteVisitSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    landlordListing: { findFirst: vi.fn() },
    agentProposal: { findUnique: vi.fn(), updateMany: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return { db };
});
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/admin/permissions", () => ({ hasAdminPermission: vi.fn() }));
vi.mock("@/services/admin/cases", () => ({ openOrJoinCase: vi.fn() }));
vi.mock("@/services/auth/supabaseAuthService", () => ({ consumeRateLimits: vi.fn() }));
vi.mock("@/services/email/mailer", () => ({ sendSiteVisitEmail: vi.fn() }));
vi.mock("@/services/chat/threads", () => ({ closePrivateListingThread: vi.fn() }));
vi.mock("@/services/landlord/marketplace", () => ({
  isVerifiedAgent: vi.fn(),
  notifyProfile: vi.fn(),
  UNVERIFIED_AGENT_MESSAGE: "verify first",
}));

import { Prisma } from "@/generated/prisma/client";
import { KycStatus, Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { openOrJoinCase } from "@/services/admin/cases";
import { hasAdminPermission } from "@/services/admin/permissions";
import { consumeRateLimits } from "@/services/auth/supabaseAuthService";
import { closePrivateListingThread } from "@/services/chat/threads";
import { isVerifiedAgent, notifyProfile } from "@/services/landlord/marketplace";
import {
  acceptVisit,
  cancelOpenVisits,
  cancelVisitAsAgent,
  cancelVisitAsLandlord,
  cleanVisitText,
  declineVisit,
  DEFAULT_SETTINGS,
  disputeVisit,
  expireStaleVisits,
  markVisitDone,
  parseSlots,
  remindUpcomingVisits,
  requestVisit,
  resolveVisitDispute,
  updateSiteVisitSettings,
} from "@/services/landlord/siteVisits";

const mockDb = vi.mocked(db, true);
const AGENT = {
  profileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  legacyUserId: "agent-1",
  role: Role.AGENT,
};
const LANDLORD = {
  profileId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  legacyUserId: "landlord-1",
  role: Role.LANDLORD,
  kycStatus: KycStatus.APPROVED,
};
const ADMIN = {
  profileId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  legacyUserId: "admin-1",
};
const LISTING = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const VISIT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
// Tuesday 1 December 2026, 09:00 UK (GMT).
const NOW = new Date("2026-12-01T09:00:00Z");
const SLOT = new Date("2026-12-03T10:00:00Z");
const LISTING_ROW = {
  id: LISTING,
  title: "Terrace in Leeds",
  ownerId: LANDLORD.profileId,
};

function actions(): string[] {
  return vi.mocked(writeAudit).mock.calls.map((call) => call[0].action);
}
function notified(): string[] {
  return vi.mocked(notifyProfile).mock.calls.map((call) => `${call[0]}:${call[1]}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(consumeRateLimits).mockResolvedValue(true);
  vi.mocked(isVerifiedAgent).mockResolvedValue(true);
  vi.mocked(hasAdminPermission).mockResolvedValue(true);
  mockDb.siteVisitSettings.findUnique.mockResolvedValue(null);
  mockDb.siteVisit.updateMany.mockResolvedValue({ count: 1 });
  mockDb.siteVisit.findMany.mockResolvedValue([]);
  mockDb.siteVisit.count.mockResolvedValue(0);
  mockDb.agentProposal.findUnique.mockResolvedValue(null);
  mockDb.$executeRaw.mockResolvedValue(0);
});

describe("cleanVisitText", () => {
  it("keeps plain text and removes contact details, links and markup", () => {
    expect(
      cleanVisitText("Call me on 07700 900123 or a@b.co <b>now</b> www.x.com", 500),
    ).toBe("Call me on [removed] or [removed] now [removed]");
    expect(cleanVisitText("   ", 500)).toBeNull();
    expect(cleanVisitText(42, 500)).toBeNull();
    expect(cleanVisitText("x".repeat(600), 500)).toHaveLength(500);
  });
});

describe("parseSlots", () => {
  it("accepts up to three UK times, sorted and de-duplicated", () => {
    const result = parseSlots(
      ["2026-12-04T14:00", "2026-12-03T10:00", "2026-12-03T10:00"],
      DEFAULT_SETTINGS,
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      slots: [new Date("2026-12-03T10:00:00Z"), new Date("2026-12-04T14:00:00Z")],
    });
  });

  it.each([
    [[], /at least one/],
    [["", " "], /at least one/],
    [["not a time"], /date and time/],
    [["2026-12-01T18:00"], /notice/],
    [["2027-01-15T10:00"], /within the next 30 days/],
    [["2026-12-03T07:30"], /08:00 and 19:00/],
    [["2026-12-03T19:00"], /08:00 and 19:00/],
  ])("refuses %j", (slots, error) => {
    const result = parseSlots(slots, DEFAULT_SETTINGS, NOW);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(error);
  });
});

describe("requestVisit (agent)", () => {
  const request = { slots: ["2026-12-03T10:00"], message: "Ring 07700 900123" };

  beforeEach(() => {
    mockDb.landlordListing.findFirst.mockResolvedValue(LISTING_ROW as never);
  });

  it("creates a request, cleans the note, audits and tells the landlord", async () => {
    const result = await requestVisit(AGENT, LISTING, request, NOW);
    expect(result).toMatchObject({ ok: true });
    expect(mockDb.siteVisit.create.mock.calls[0][0].data).toMatchObject({
      listingId: LISTING,
      agentId: AGENT.profileId,
      proposedSlots: [SLOT],
      agentMessage: "Ring [removed]",
    });
    // Only an approved listing in the pool (no offered or active mandate).
    expect(mockDb.landlordListing.findFirst.mock.calls[0][0]).toMatchObject({
      where: { id: LISTING, status: "APPROVED", mandates: { none: expect.anything() } },
    });
    expect(mockDb.$executeRaw).toHaveBeenCalled(); // stale requests expire first
    expect(actions()).toEqual(["SITE_VISIT_REQUESTED"]);
    expect(notified()).toEqual([`${LANDLORD.profileId}:visit.landlord`]);
  });

  it("checks the rate limit, the agent and the listing first", async () => {
    vi.mocked(consumeRateLimits).mockResolvedValueOnce(false);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 429,
    });
    vi.mocked(isVerifiedAgent).mockResolvedValueOnce(false);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 403,
    });
    expect(await requestVisit(AGENT, "../x", request, NOW)).toMatchObject({
      status: 404,
    });
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(null);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 404,
    });
    expect(mockDb.siteVisit.create).not.toHaveBeenCalled();
  });

  it.each([
    ["an open request", [{ status: "REQUESTED" }]],
    ["a confirmed visit", [{ status: "CONFIRMED" }]],
    ["a completed visit", [{ status: "COMPLETED" }]],
    ["a recent decline", [{ status: "DECLINED", respondedAt: new Date("2026-11-25") }]],
    [
      "a recent landlord cancellation",
      [
        {
          status: "CANCELLED",
          cancelledBy: LANDLORD.profileId,
          cancelledAt: new Date("2026-11-25"),
        },
      ],
    ],
    ["a no-show", [{ status: "NO_SHOW" }]],
  ])("refuses an agent with %s", async (_label, history) => {
    mockDb.siteVisit.findMany.mockResolvedValueOnce(history as never);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(mockDb.siteVisit.create).not.toHaveBeenCalled();
  });

  it("lets an agent ask again after their own cancellation or an old decline", async () => {
    mockDb.siteVisit.findMany.mockResolvedValueOnce([
      {
        status: "CANCELLED",
        cancelledBy: AGENT.profileId,
        cancelledAt: new Date("2026-11-30"),
      },
      { status: "DECLINED", respondedAt: new Date("2026-10-01") },
      { status: "EXPIRED" },
    ] as never);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({ ok: true });
  });

  it("refuses once the listing or the agent is at the cap", async () => {
    mockDb.siteVisit.count.mockResolvedValueOnce(5).mockResolvedValueOnce(0);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/maximum number of visits/),
    });
    mockDb.siteVisit.count.mockResolvedValueOnce(0).mockResolvedValueOnce(10);
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/maximum number of open visit requests/),
    });
  });

  it("turns database guards into clear refusals", async () => {
    mockDb.siteVisit.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "x",
      }),
    );
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 409,
    });
    mockDb.siteVisit.create.mockRejectedValueOnce(
      new Error("This property has the maximum number of open visits"),
    );
    expect(await requestVisit(AGENT, LISTING, request, NOW)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/maximum number of visits/),
    });
  });
});

describe("landlord decisions", () => {
  const requested = {
    id: VISIT,
    status: "REQUESTED",
    agentId: AGENT.profileId,
    proposedSlots: [SLOT, new Date("2026-12-04T14:00:00Z")],
    completedAt: null,
    listing: { id: LISTING, title: "Terrace in Leeds" },
  };

  it("accepts one suggested time, scoped to the owner, and shares the address", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValueOnce(requested as never);
    const result = await acceptVisit(
      LANDLORD,
      VISIT,
      { slot: SLOT.toISOString(), accessNotes: "Key safe; call 07700 900123" },
      NOW,
    );
    expect(result).toEqual({ ok: true });
    expect(mockDb.siteVisit.findFirst.mock.calls[0][0]).toMatchObject({
      where: { id: VISIT, listing: { ownerId: LANDLORD.profileId } },
    });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toEqual({
      where: { id: VISIT, status: "REQUESTED" },
      data: {
        status: "CONFIRMED",
        confirmedSlot: SLOT,
        respondedAt: NOW,
        accessNotes: "Key safe; call [removed]",
      },
    });
    expect(vi.mocked(writeAudit).mock.calls[0][0]).toMatchObject({
      action: "SITE_VISIT_CONFIRMED",
      meta: { addressShared: true, agentId: AGENT.profileId },
    });
    expect(notified()).toEqual([`${AGENT.profileId}:visit.agent`]);
  });

  it("refuses a time the agent did not suggest, a past time, or a closed request", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValue(requested as never);
    expect(
      await acceptVisit(LANDLORD, VISIT, { slot: "2026-12-05T10:00:00.000Z" }, NOW),
    ).toMatchObject({ ok: false });
    expect(
      await acceptVisit(
        LANDLORD,
        VISIT,
        { slot: SLOT.toISOString() },
        new Date("2026-12-05"),
      ),
    ).toMatchObject({ status: 409 });
    mockDb.siteVisit.findFirst.mockResolvedValue({
      ...requested,
      status: "DECLINED",
    } as never);
    expect(
      await acceptVisit(LANDLORD, VISIT, { slot: SLOT.toISOString() }, NOW),
    ).toMatchObject({ status: 409 });
    mockDb.siteVisit.findFirst.mockResolvedValue(null);
    expect(
      await acceptVisit(LANDLORD, VISIT, { slot: SLOT.toISOString() }, NOW),
    ).toMatchObject({ status: 404 });
    expect(
      await acceptVisit({ ...LANDLORD, role: Role.AGENT }, VISIT, { slot: "x" }, NOW),
    ).toMatchObject({ status: 404 });
    expect(mockDb.siteVisit.updateMany).not.toHaveBeenCalled();
  });

  it("declines and cancels only from the right states", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValue(requested as never);
    await declineVisit(LANDLORD, VISIT, "Not convenient", NOW);
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: VISIT, status: "REQUESTED" },
      data: { status: "DECLINED", responseReason: "Not convenient" },
    });
    await cancelVisitAsLandlord(LANDLORD, VISIT, "", NOW);
    expect(mockDb.siteVisit.updateMany.mock.calls[1][0]).toMatchObject({
      where: { id: VISIT, status: { in: ["REQUESTED", "CONFIRMED"] } },
      data: { status: "CANCELLED", cancelledBy: LANDLORD.profileId },
    });
    mockDb.siteVisit.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await declineVisit(LANDLORD, VISIT, "", NOW)).toMatchObject({ status: 409 });
  });

  it("disputes a visit marked done, within the window, and opens a case", async () => {
    const completed = {
      ...requested,
      status: "COMPLETED",
      completedAt: new Date("2026-11-30T12:00:00Z"),
    };
    mockDb.siteVisit.findFirst.mockResolvedValue(completed as never);
    expect(await disputeVisit(LANDLORD, VISIT, "short", NOW)).toMatchObject({
      ok: false,
    });
    expect(
      await disputeVisit(LANDLORD, VISIT, "Nobody came to the property at all.", NOW),
    ).toEqual({ ok: true });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: VISIT, status: "COMPLETED" },
      data: { status: "DISPUTED", disputedAt: NOW },
    });
    expect(openOrJoinCase).toHaveBeenCalledWith(
      expect.objectContaining({ subjectType: "USER", subjectId: AGENT.profileId }),
    );
    // 72 hours later it is too late.
    expect(
      await disputeVisit(
        LANDLORD,
        VISIT,
        "Nobody came to the property at all.",
        new Date("2026-12-03T13:00:00Z"),
      ),
    ).toMatchObject({ status: 409 });
  });
});

describe("agent follow-up", () => {
  const confirmed = {
    id: VISIT,
    status: "CONFIRMED",
    confirmedSlot: SLOT,
    listing: LISTING_ROW,
  };

  it("marks done only after the confirmed time has started", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValue(confirmed as never);
    expect(await markVisitDone(AGENT, VISIT, NOW)).toMatchObject({ status: 409 });
    const after = new Date("2026-12-03T11:00:00Z");
    expect(await markVisitDone(AGENT, VISIT, after)).toEqual({ ok: true });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: VISIT,
        agentId: AGENT.profileId,
        status: "CONFIRMED",
        confirmedSlot: { lte: after },
      },
      data: { status: "COMPLETED", completedAt: after },
    });
    expect(mockDb.siteVisit.findFirst.mock.calls[0][0]).toMatchObject({
      where: { id: VISIT, agentId: AGENT.profileId },
    });
    expect(notified()).toEqual([`${LANDLORD.profileId}:visit.landlord`]);
  });

  it("cancels only the agent's own open visit", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValueOnce(null);
    expect(await cancelVisitAsAgent(AGENT, VISIT, "", NOW)).toMatchObject({
      status: 404,
    });
    mockDb.siteVisit.findFirst.mockResolvedValueOnce(confirmed as never);
    expect(await cancelVisitAsAgent(AGENT, VISIT, "Ill", NOW)).toEqual({ ok: true });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: VISIT, agentId: AGENT.profileId },
      data: { status: "CANCELLED", cancelledBy: AGENT.profileId },
    });
  });
});

describe("Admin", () => {
  const disputed = {
    id: VISIT,
    agentId: AGENT.profileId,
    listing: LISTING_ROW,
  };

  it("needs case management to decide", async () => {
    vi.mocked(hasAdminPermission).mockResolvedValueOnce(false);
    expect(
      await resolveVisitDispute(ADMIN, VISIT, {
        outcome: "NO_SHOW",
        resolution: "x".repeat(20),
      }),
    ).toMatchObject({ status: 403 });
  });

  it("a no-show withdraws the agent's proposal and closes their chat", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValueOnce(disputed as never);
    const result = await resolveVisitDispute(
      ADMIN,
      VISIT,
      {
        outcome: "NO_SHOW",
        resolution: "The landlord's doorbell camera shows nobody came.",
      },
      NOW,
    );
    expect(result).toEqual({ ok: true });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: VISIT, status: "DISPUTED" },
      data: { status: "NO_SHOW", resolvedBy: ADMIN.profileId },
    });
    expect(mockDb.agentProposal.updateMany.mock.calls[0][0]).toMatchObject({
      where: { listingId: LISTING, agentId: AGENT.profileId, status: "SUBMITTED" },
      data: { status: "WITHDRAWN" },
    });
    expect(closePrivateListingThread).toHaveBeenCalled();
    expect(notified().sort()).toEqual(
      [`${AGENT.profileId}:visit.agent`, `${LANDLORD.profileId}:visit.landlord`].sort(),
    );
  });

  it("upholding the visit leaves the proposal alone", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValueOnce(disputed as never);
    await resolveVisitDispute(
      ADMIN,
      VISIT,
      { outcome: "COMPLETED", resolution: "The agent sent dated photos from inside." },
      NOW,
    );
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0].data).toMatchObject({
      status: "COMPLETED",
    });
    expect(mockDb.agentProposal.updateMany).not.toHaveBeenCalled();
  });

  it("visit rules need listing moderation and stay in range", async () => {
    const rules = { ...DEFAULT_SETTINGS };
    vi.mocked(hasAdminPermission).mockResolvedValueOnce(false);
    expect(await updateSiteVisitSettings(ADMIN, rules)).toMatchObject({ status: 403 });
    expect(
      await updateSiteVisitSettings(ADMIN, { ...rules, maxOpenPerListing: 0 }),
    ).toMatchObject({ ok: false });
    expect(await updateSiteVisitSettings(ADMIN, { ...rules, extra: 1 })).toMatchObject({
      ok: false,
    });
    expect(
      await updateSiteVisitSettings(ADMIN, { ...rules, maxOpenPerListing: "7" }),
    ).toEqual({
      ok: true,
    });
    expect(mockDb.siteVisitSettings.upsert.mock.calls[0][0].update).toMatchObject({
      maxOpenPerListing: 7,
      updatedBy: ADMIN.profileId,
    });
  });
});

describe("pipeline events and housekeeping", () => {
  it("cancels other agents' open visits when a mandate starts", async () => {
    mockDb.siteVisit.findMany.mockResolvedValueOnce([
      { agentId: "other", listing: LISTING_ROW },
    ] as never);
    expect(
      await cancelOpenVisits(LISTING, {
        exceptAgentId: AGENT.profileId,
        actorId: null,
        reason: "The landlord appointed another agent.",
      }),
    ).toBe(1);
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0].where).toEqual({
      listingId: LISTING,
      status: { in: ["REQUESTED", "CONFIRMED"] },
      agentId: { not: AGENT.profileId },
    });
    expect(notified()).toEqual(["other:visit.agent"]);
  });

  it("sends each reminder once, claiming it before sending", async () => {
    mockDb.siteVisit.findMany.mockResolvedValueOnce([
      { id: "v1", agentId: AGENT.profileId, listing: LISTING_ROW },
      { id: "v2", agentId: AGENT.profileId, listing: LISTING_ROW },
    ] as never);
    mockDb.siteVisit.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    expect(await remindUpcomingVisits(NOW)).toEqual({ visitReminders: 1 });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "v1", reminderSentAt: null, status: "CONFIRMED" },
    });
    expect(notifyProfile).toHaveBeenCalledTimes(2);
  });

  it("expires stale requests and confirmed visits never marked done", async () => {
    mockDb.$executeRaw.mockResolvedValueOnce(2);
    mockDb.siteVisit.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await expireStaleVisits(NOW)).toEqual({
      expiredRequests: 2,
      expiredConfirmed: 1,
    });
    expect(mockDb.siteVisit.updateMany.mock.calls[0][0]).toEqual({
      where: {
        status: "CONFIRMED",
        confirmedSlot: { lt: new Date("2026-11-24T09:00:00Z") },
      },
      data: { status: "EXPIRED" },
    });
  });
});
