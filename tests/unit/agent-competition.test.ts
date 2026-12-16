import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mockDb = vi.hoisted(() => ({
  landlordListing: { findUnique: vi.fn(), findFirst: vi.fn() },
  agentCompetition: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  agentProposal: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
  agentShortlistEntry: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  mandate: { findFirst: vi.fn() },
  scoringRun: { findUnique: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/reviews/reviews", () => ({ ratingSummaries: vi.fn() }));
// ADR-104: no upheld complaints in these unit cases.
vi.mock("@/services/reputation/complaints", () => ({
  applyPenalties: vi.fn(async (entries: unknown[]) => entries),
}));
vi.mock("@/services/scoring/platformSettings", () => ({
  getPlatformSettings: vi.fn(),
  getPlatformSettingsAt: vi.fn(),
}));
vi.mock("@/services/scoring/runs", () => ({
  runCompetition: vi.fn(),
  explainOwnResult: vi.fn(),
  overrideRun: vi.fn(),
}));
vi.mock("@/services/admin/permissions", () => ({ hasAdminPermission: vi.fn() }));
// ADR-110: the round's emails, checked as calls here.
vi.mock("@/services/landlord/agentRoundNotices", () => ({
  tellRoundScored: vi.fn(),
  tellShortlisted: vi.fn(),
  tellRoundReviewed: vi.fn(),
}));

import { Prisma } from "@/generated/prisma/client";
import { KycStatus, Role } from "@/generated/prisma/enums";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  chooseGateMessage,
  closeDueCompetitions,
  competitionForAgent,
  competitionForOwner,
  currentRound,
  entriesFor,
  overrideAgentRound,
  proposalGate,
  shortlistAgent,
  visitGateMessage,
  type ProposalForScoring,
} from "@/services/landlord/agentCompetition";
import {
  tellRoundReviewed,
  tellRoundScored,
  tellShortlisted,
} from "@/services/landlord/agentRoundNotices";
import { ratingSummaries } from "@/services/reviews/reviews";
import { scoreCompetition } from "@/services/scoring/engine";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
} from "@/services/scoring/platformSettings";
import { explainOwnResult, overrideRun, runCompetition } from "@/services/scoring/runs";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";

/** Developer Brief v3.0 §4 step 2, §7 (ADR-092): agent competition rounds. */
const LISTING = "11111111-1111-4111-8111-111111111111";
const PROPOSAL = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-07T12:00:00Z");
const HOUR = 3_600_000;
const LANDLORD = {
  profileId: "landlord-1",
  legacyUserId: "landlord-user",
  role: Role.LANDLORD,
  kycStatus: KycStatus.APPROVED,
};

const round = (extra: Record<string, unknown> = {}) => ({
  id: "round-1",
  listingId: LISTING,
  status: "OPEN",
  opensAt: new Date(NOW.getTime() - HOUR),
  closesAt: new Date(NOW.getTime() + 47 * HOUR),
  settingsVersion: 0,
  scoringRunId: null,
  closedAt: null,
  createdAt: new Date(NOW.getTime() - HOUR),
  ...extra,
});
const closed = (extra: Record<string, unknown> = {}) =>
  round({
    status: "CLOSED",
    closesAt: new Date(NOW.getTime() - HOUR),
    closedAt: new Date(NOW.getTime() - HOUR),
    scoringRunId: "run-1",
    ...extra,
  });

const SCORED_RESULTS = [
  {
    id: "p1",
    ownerId: "a1",
    rank: 1,
    total: 81,
    tied: false,
    penalised: false,
    breakdown: [],
  },
  {
    id: "p2",
    ownerId: "a2",
    rank: 2,
    total: 64,
    tied: false,
    penalised: false,
    breakdown: [],
  },
];
const SCORED = { ok: true, runId: "run-9", outcome: { results: SCORED_RESULTS } };

const proposal = (
  id: string,
  agentId: string,
  valuation: number,
  fee: { bps?: number; fixed?: number },
  weeks: number | null,
  minute = 0,
): ProposalForScoring => ({
  id,
  agentId,
  valuationGBP: BigInt(valuation),
  feeType: fee.fixed === undefined ? "PERCENT" : "FIXED",
  feeBasisPoints: fee.bps ?? null,
  feeGBP: fee.fixed === undefined ? null : BigInt(fee.fixed),
  timelineWeeks: weeks,
  submittedAt: new Date(NOW.getTime() + minute * 60_000),
});

const inPool = (yes = true) =>
  mockDb.landlordListing.findUnique.mockResolvedValue({
    status: yes ? "APPROVED" : "WITHDRAWN",
    mandates: [],
  });

// Calls that take no `now` read the clock; pin it to the fixtures' date so the
// suite does not start failing once the real date passes their windows.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.resetAllMocks();
  inPool();
  mockDb.mandate.findFirst.mockResolvedValue(null);
  mockDb.agentCompetition.findFirst.mockResolvedValue(round());
  mockDb.agentCompetition.updateMany.mockResolvedValue({ count: 1 });
  mockDb.agentProposal.findMany.mockResolvedValue([]);
  mockDb.agentProposal.count.mockResolvedValue(0);
  mockDb.agentShortlistEntry.findMany.mockResolvedValue([]);
  mockDb.agentShortlistEntry.findFirst.mockResolvedValue(null);
  vi.mocked(ratingSummaries).mockResolvedValue(new Map());
  vi.mocked(getPlatformSettings).mockResolvedValue({
    version: 4,
    settings: DEFAULT_PLATFORM_SETTINGS,
  });
  vi.mocked(getPlatformSettingsAt).mockResolvedValue({
    version: 0,
    settings: DEFAULT_PLATFORM_SETTINGS,
  });
});

describe("entriesFor", () => {
  it("prices a percentage fee on the middle valuation, the same for every agent", () => {
    const entries = entriesFor(
      [
        proposal("low", "a1", 15_000_000, { bps: 150 }, 20),
        proposal("mid", "a2", 16_000_000, { bps: 150 }, 20),
        proposal("high", "a3", 20_000_000, { bps: 150 }, 20),
      ],
      new Map(),
    );
    // 1.5% of the £160,000 median for all three: a low valuation does not make a fee cheaper.
    expect(entries.map((entry) => entry.values.fee)).toEqual([240_000, 240_000, 240_000]);
  });

  it("uses a fixed fee as it is and carries reviews, valuation and timeline", () => {
    const [entry] = entriesFor(
      [proposal("p", "a1", 16_000_000, { fixed: 300_000 }, 26)],
      new Map([["a1", { average: 4.5, count: 6 }]]),
    );
    expect(entry).toMatchObject({
      id: "p",
      ownerId: "a1",
      values: { reviews: 4.5, fee: 300_000, valuation: 16_000_000, timeline: 26 },
    });
  });

  it("treats an agent with no reviews as unrated, and breaks ties by who offered first", () => {
    const entries = entriesFor(
      [
        proposal("second", "a1", 16_000_000, { bps: 150 }, 20, 5),
        proposal("first", "a2", 16_000_000, { bps: 150 }, 20, 1),
      ],
      new Map([["a1", { average: 0, count: 0 }]]),
    );
    expect(entries[0].values.reviews).toBeNull();
    const outcome = scoreCompetition(
      "AGENT",
      DEFAULT_PLATFORM_SETTINGS.weights.AGENT,
      entries,
    );
    expect(outcome.results.map((result) => result.id)).toEqual(["first", "second"]);
  });
});

describe("currentRound", () => {
  it("opens a round with the Admin window and pins the settings version", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(null);
    mockDb.agentCompetition.create.mockImplementation(async ({ data }) => data);
    const result = await currentRound(LISTING, NOW);
    const data = mockDb.agentCompetition.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ listingId: LISTING, opensAt: NOW, settingsVersion: 4 });
    expect(data.closesAt.getTime() - NOW.getTime()).toBe(48 * HOUR);
    expect(result?.listingId).toBe(LISTING);
  });

  it("uses the round another request opened at the same moment", async () => {
    mockDb.agentCompetition.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(round({ id: "theirs" }));
    mockDb.agentCompetition.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "t",
      }),
    );
    expect((await currentRound(LISTING, NOW))?.id).toBe("theirs");
  });

  it("opens nothing when the listing is not in the agent pool", async () => {
    inPool(false);
    mockDb.agentCompetition.findFirst.mockResolvedValue(null);
    expect(await currentRound(LISTING, NOW)).toBeNull();
    expect(mockDb.agentCompetition.create).not.toHaveBeenCalled();
  });

  it("leaves an open round alone before its deadline", async () => {
    expect((await currentRound(LISTING, NOW))?.status).toBe("OPEN");
    expect(runCompetition).not.toHaveBeenCalled();
    expect(mockDb.agentCompetition.updateMany).not.toHaveBeenCalled();
  });

  it("extends the window when it ends with no offers", async () => {
    const due = round({ closesAt: new Date(NOW.getTime() - 1000) });
    mockDb.agentCompetition.findFirst.mockResolvedValue(due);
    mockDb.agentCompetition.findUnique.mockResolvedValue(due);
    await currentRound(LISTING, NOW);
    const call = mockDb.agentCompetition.updateMany.mock.calls[0][0];
    expect(call.where).toMatchObject({ id: "round-1", status: "OPEN" });
    expect(call.data.closesAt.getTime() - NOW.getTime()).toBe(48 * HOUR);
    expect(runCompetition).not.toHaveBeenCalled();
  });

  it("scores and closes the round when the window ends with offers", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(
      round({ closesAt: new Date(NOW.getTime() - 1000), settingsVersion: 2 }),
    );
    mockDb.agentProposal.findMany.mockResolvedValue([
      proposal("p1", "a1", 16_000_000, { bps: 150 }, 20),
      proposal("p2", "a2", 17_000_000, { bps: 125 }, 24),
    ]);
    vi.mocked(runCompetition).mockResolvedValue(SCORED as never);
    mockDb.agentCompetition.findUnique.mockResolvedValue(
      closed({ scoringRunId: "run-9" }),
    );

    const result = await currentRound(LISTING, NOW);
    expect(vi.mocked(runCompetition).mock.calls[0][0]).toMatchObject({
      competition: "AGENT",
      contextId: "round-1",
      settingsVersion: 2,
    });
    expect(vi.mocked(runCompetition).mock.calls[0][0].entries).toHaveLength(2);
    expect(mockDb.agentCompetition.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "round-1", status: "OPEN" },
      data: { status: "CLOSED", closedAt: NOW, scoringRunId: "run-9" },
    });
    expect(result?.status).toBe("CLOSED");
    // ADR-110: "scores are ready" to the landlord and each agent who offered.
    expect(tellRoundScored).toHaveBeenCalledWith(LISTING, SCORED_RESULTS);
  });

  it("sends no emails when another request closed the round first", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(
      round({ closesAt: new Date(NOW.getTime() - 1000) }),
    );
    mockDb.agentProposal.findMany.mockResolvedValue([
      proposal("p1", "a1", 16_000_000, { bps: 150 }, 20),
    ]);
    vi.mocked(runCompetition).mockResolvedValue(SCORED as never);
    mockDb.agentCompetition.updateMany.mockResolvedValue({ count: 0 });
    mockDb.agentCompetition.findUnique.mockResolvedValue(closed());
    await currentRound(LISTING, NOW);
    expect(tellRoundScored).not.toHaveBeenCalled();
  });

  it("ends a round once its mandate is accepted, and a new one opens when the listing returns", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.mandate.findFirst.mockResolvedValue({ id: "mandate-1" });
    mockDb.agentCompetition.create.mockImplementation(async ({ data }) => data);
    const result = await currentRound(LISTING, NOW);
    expect(mockDb.agentCompetition.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "round-1", endedAt: null },
      data: { endedAt: NOW },
    });
    expect(result?.id).not.toBe("round-1");
    expect(mockDb.agentCompetition.create).toHaveBeenCalledTimes(1);
  });

  it("replaces a scored round when every offer in it has gone", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentProposal.count.mockResolvedValue(0);
    mockDb.agentCompetition.create.mockImplementation(async ({ data }) => data);
    await currentRound(LISTING, NOW);
    expect(mockDb.agentCompetition.create).toHaveBeenCalledTimes(1);
  });

  it("keeps a scored round while the chosen agent is deciding", async () => {
    mockDb.landlordListing.findUnique.mockResolvedValue({
      status: "APPROVED",
      mandates: [{ id: "offered" }],
    });
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    expect((await currentRound(LISTING, NOW))?.id).toBe("round-1");
    expect(mockDb.agentCompetition.updateMany).not.toHaveBeenCalled();
  });
});

describe("closeDueCompetitions", () => {
  it("counts the rounds it scored", async () => {
    mockDb.agentCompetition.findMany.mockResolvedValue([{ listingId: LISTING }]);
    mockDb.agentCompetition.findFirst.mockResolvedValue(
      round({ closesAt: new Date(NOW.getTime() - 1000) }),
    );
    mockDb.agentProposal.findMany.mockResolvedValue([
      proposal("p1", "a1", 16_000_000, { bps: 150 }, 20),
    ]);
    vi.mocked(runCompetition).mockResolvedValue(SCORED as never);
    mockDb.agentCompetition.findUnique.mockResolvedValue(closed());
    expect(await closeDueCompetitions(NOW)).toEqual({ due: 1, closed: 1 });
  });
});

describe("gates on the existing proposal, visit and mandate rules", () => {
  it("lets agents offer in an open round, with the minimum fee from its settings", async () => {
    const settings = structuredClone(DEFAULT_PLATFORM_SETTINGS);
    settings.agentMinFeeBasisPoints = 100;
    vi.mocked(getPlatformSettingsAt).mockResolvedValue({ version: 0, settings });
    expect(await proposalGate(LISTING, NOW)).toEqual({
      ok: true,
      mode: "round",
      roundId: "round-1",
      minFeeBasisPoints: 100,
    });
  });

  it("refuses offers once the round is scored, and keeps legacy listings on the old rules", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentProposal.count.mockResolvedValue(2);
    expect(await proposalGate(LISTING, NOW)).toMatchObject({ ok: false, status: 409 });
    mockDb.agentCompetition.findFirst.mockResolvedValue(round({ status: "LEGACY" }));
    expect(await proposalGate(LISTING, NOW)).toEqual({ ok: true, mode: "legacy" });
    expect(await visitGateMessage("a1", LISTING)).toBeNull();
    expect(
      await chooseGateMessage({ id: PROPOSAL, listingId: LISTING, competitionId: null }),
    ).toBeNull();
  });

  it("allows a visit only to a shortlisted agent, after offers close", async () => {
    expect(await visitGateMessage("a1", LISTING)).toMatch(/shortlists up to three/);
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentProposal.count.mockResolvedValue(2);
    expect(await visitGateMessage("a1", LISTING)).toMatch(/shortlists up to three/);
    mockDb.agentShortlistEntry.findFirst.mockResolvedValue({ proposalId: PROPOSAL });
    expect(await visitGateMessage("a1", LISTING)).toBeNull();
  });

  it("lets the landlord choose only after offers close, and only from the shortlist if there is one", async () => {
    const mine = { id: PROPOSAL, listingId: LISTING, competitionId: "round-1" };
    expect(await chooseGateMessage(mine)).toMatch(/once offers close/);

    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentProposal.count.mockResolvedValue(2);
    expect(await chooseGateMessage(mine)).toBeNull();
    expect(await chooseGateMessage({ ...mine, competitionId: "older" })).toMatch(
      /earlier round/,
    );

    mockDb.agentShortlistEntry.findMany.mockResolvedValue([
      { proposalId: "someone-else" },
    ]);
    expect(await chooseGateMessage(mine)).toMatch(/shortlisted/);
    mockDb.agentShortlistEntry.findMany.mockResolvedValue([{ proposalId: PROPOSAL }]);
    expect(await chooseGateMessage(mine)).toBeNull();
  });
});

describe("shortlistAgent", () => {
  const found = {
    id: PROPOSAL,
    agentId: "a1",
    listingId: LISTING,
    competitionId: "round-1",
  };
  beforeEach(() => {
    mockDb.agentProposal.findFirst.mockResolvedValue(found);
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentProposal.count.mockResolvedValue(3);
  });

  it("adds an agent to the shortlist and audits it", async () => {
    expect(await shortlistAgent(LANDLORD, PROPOSAL)).toEqual({
      ok: true,
      data: { listingId: LISTING },
    });
    expect(mockDb.agentShortlistEntry.create.mock.calls[0][0].data).toEqual({
      competitionId: "round-1",
      proposalId: PROPOSAL,
      agentId: "a1",
    });
    expect(vi.mocked(writeAudit).mock.calls[0][0]).toMatchObject({
      action: "AGENT_SHORTLISTED",
      entityId: PROPOSAL,
    });
    // ADR-110: the agent is told by email.
    expect(tellShortlisted).toHaveBeenCalledWith("a1", LISTING);
    // Only the listing's owner, only an open proposal.
    expect(mockDb.agentProposal.findFirst.mock.calls[0][0].where).toMatchObject({
      status: "SUBMITTED",
      listing: { ownerId: "landlord-1" },
    });
  });

  it("refuses a fourth agent, a repeat, and anyone but the landlord", async () => {
    mockDb.agentShortlistEntry.findMany.mockResolvedValue([
      { proposalId: "x" },
      { proposalId: "y" },
      { proposalId: "z" },
    ]);
    expect(await shortlistAgent(LANDLORD, PROPOSAL)).toMatchObject({ status: 409 });
    mockDb.agentShortlistEntry.findMany.mockResolvedValue([{ proposalId: PROPOSAL }]);
    expect(await shortlistAgent(LANDLORD, PROPOSAL)).toMatchObject({ status: 409 });
    expect(
      await shortlistAgent({ ...LANDLORD, role: Role.AGENT }, PROPOSAL),
    ).toMatchObject({ status: 403 });
    expect(mockDb.agentShortlistEntry.create).not.toHaveBeenCalled();
  });

  it("refuses while offers are open, and reports the database guard as full", async () => {
    mockDb.agentCompetition.findFirst.mockResolvedValue(round());
    expect(await shortlistAgent(LANDLORD, PROPOSAL)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/once offers close/),
    });
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentShortlistEntry.create.mockRejectedValue(new Error("check_violation"));
    expect(await shortlistAgent(LANDLORD, PROPOSAL)).toMatchObject({ status: 409 });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

describe("what each side sees", () => {
  it("shows the landlord provisional scores while offers are open", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValue({ id: LISTING });
    mockDb.agentProposal.findMany.mockResolvedValue([
      proposal("p1", "a1", 16_000_000, { bps: 150 }, 20),
      proposal("p2", "a2", 16_000_000, { bps: 300 }, 40),
    ]);
    const view = await competitionForOwner(LANDLORD, LISTING);
    expect(view).toMatchObject({
      phase: "open",
      offers: 2,
      provisional: true,
      shortlistLeft: 3,
    });
    expect(view?.scores.p1.rank).toBe(1);
    expect(view?.scores.p1.total).toBeGreaterThan(view?.scores.p2.total ?? 0);
    expect(runCompetition).not.toHaveBeenCalled();
  });

  it("shows the landlord the stored scores and shortlist once closed", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValue({ id: LISTING });
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentProposal.count.mockResolvedValue(2);
    mockDb.scoringRun.findUnique.mockResolvedValue({
      results: [{ id: "p1", rank: 1, total: 88.5, tied: false, breakdown: [] }],
    });
    mockDb.agentShortlistEntry.findMany.mockResolvedValue([{ proposalId: "p1" }]);
    expect(await competitionForOwner(LANDLORD, LISTING)).toMatchObject({
      phase: "closed",
      provisional: false,
      shortlisted: ["p1"],
      shortlistLeft: 2,
      scores: { p1: { rank: 1, total: 88.5 } },
      reviewedPick: null,
    });
  });

  it("marks the agent an Admin ranked first after a review (ADR-110)", async () => {
    mockDb.agentProposal.count.mockResolvedValue(2);
    mockDb.landlordListing.findFirst.mockResolvedValue({ id: LISTING });
    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.scoringRun.findUnique.mockResolvedValue({
      results: [{ id: "p1", rank: 1, total: 88.5, tied: false, breakdown: [] }],
      overrideWinnerEntryId: "p2",
    });
    expect(await competitionForOwner(LANDLORD, LISTING)).toMatchObject({
      reviewedPick: "p2",
    });
  });

  it("shows nothing to someone who does not own the listing", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValue(null);
    expect(await competitionForOwner(LANDLORD, LISTING)).toBeNull();
    expect(
      await competitionForOwner({ ...LANDLORD, role: Role.AGENT }, LISTING),
    ).toBeNull();
  });

  it("shows an agent only the count while open, and only their own result after", async () => {
    mockDb.agentProposal.count.mockResolvedValue(4);
    expect(await competitionForAgent("a1", LISTING)).toEqual({
      phase: "open",
      closesAt: round().closesAt,
      offers: 4,
      shortlisted: false,
      own: null,
    });
    expect(explainOwnResult).not.toHaveBeenCalled();

    mockDb.agentCompetition.findFirst.mockResolvedValue(closed());
    mockDb.agentShortlistEntry.findFirst.mockResolvedValue({ proposalId: "p1" });
    vi.mocked(explainOwnResult).mockResolvedValue({
      entries: 4,
      result: { id: "p1", rank: 2, total: 71.25, breakdown: [] },
    } as never);
    const view = await competitionForAgent("a1", LISTING);
    expect(view).toMatchObject({
      phase: "closed",
      shortlisted: true,
      own: { rank: 2, total: 71.25, entries: 4 },
    });
    expect(vi.mocked(explainOwnResult).mock.calls[0]).toEqual(["a1", "run-1"]);
  });
});

describe("renewal (OD-28)", () => {
  it("lets the landlord renew with the agent who held the last mandate, without waiting for the new round", async () => {
    // A new round is open after the mandate ended.
    mockDb.mandate.findFirst.mockImplementation((async (args: {
      where: { acceptedAt: unknown };
    }) =>
      // currentRound asks "accepted since this round opened?" (no); the gate
      // asks for the most recent accepted mandate (the former agent's).
      typeof args.where.acceptedAt === "object" &&
      args.where.acceptedAt !== null &&
      "gte" in args.where.acceptedAt
        ? null
        : { proposalId: PROPOSAL }) as never);
    expect(
      await chooseGateMessage({ id: PROPOSAL, listingId: LISTING, competitionId: null }),
    ).toBeNull();
    // Any other agent still waits for offers to close.
    expect(
      await chooseGateMessage({
        id: "another",
        listingId: LISTING,
        competitionId: "round-1",
      }),
    ).toMatch(/once offers close/);
  });
});

describe("overrideAgentRound (ADR-110)", () => {
  const ADMIN = { profileId: "admin-1", legacyUserId: "admin-user" };
  const ROUND = "33333333-3333-4333-8333-333333333333";
  const REASON = "Appeal upheld: reviews were miscounted.";
  beforeEach(() => {
    vi.mocked(hasAdminPermission).mockResolvedValue(true);
    mockDb.agentCompetition.findUnique.mockResolvedValue({
      listingId: LISTING,
      status: "CLOSED",
      scoringRunId: "run-1",
      endedAt: null,
    });
    mockDb.agentProposal.findFirst.mockResolvedValue({ id: PROPOSAL });
    vi.mocked(overrideRun).mockResolvedValue({ ok: true });
  });

  it("changes the round's top-ranked agent through the stored run and tells the landlord", async () => {
    expect(await overrideAgentRound(ADMIN, ROUND, PROPOSAL, REASON)).toEqual({
      ok: true,
    });
    expect(overrideRun).toHaveBeenCalledWith(ADMIN, "run-1", {
      winnerEntryId: PROPOSAL,
      reason: REASON,
    });
    expect(mockDb.agentProposal.findFirst.mock.calls[0][0].where).toMatchObject({
      id: PROPOSAL,
      status: "SUBMITTED",
    });
    expect(tellRoundReviewed).toHaveBeenCalledWith(LISTING);
  });

  it("needs project oversight", async () => {
    vi.mocked(hasAdminPermission).mockResolvedValue(false);
    expect(await overrideAgentRound(ADMIN, ROUND, PROPOSAL, REASON)).toMatchObject({
      status: 403,
    });
    expect(overrideRun).not.toHaveBeenCalled();
  });

  it("refuses an open round, an ended round and an offer that has gone", async () => {
    mockDb.agentCompetition.findUnique.mockResolvedValueOnce({
      listingId: LISTING,
      status: "OPEN",
      scoringRunId: null,
      endedAt: null,
    });
    expect(await overrideAgentRound(ADMIN, ROUND, PROPOSAL, REASON)).toMatchObject({
      status: 409,
      error: "Only a scored round can be reviewed",
    });
    mockDb.agentCompetition.findUnique.mockResolvedValueOnce({
      listingId: LISTING,
      status: "CLOSED",
      scoringRunId: "run-1",
      endedAt: NOW,
    });
    expect(await overrideAgentRound(ADMIN, ROUND, PROPOSAL, REASON)).toMatchObject({
      status: 409,
    });
    mockDb.agentProposal.findFirst.mockResolvedValueOnce(null);
    expect(await overrideAgentRound(ADMIN, ROUND, PROPOSAL, REASON)).toMatchObject({
      error: "Choose an offer that is still open",
    });
    expect(overrideRun).not.toHaveBeenCalled();
    expect(tellRoundReviewed).not.toHaveBeenCalled();
  });

  it("passes on the run's own refusal, such as a second override", async () => {
    vi.mocked(overrideRun).mockResolvedValue({
      ok: false,
      error: "This result has already been overridden",
      status: 409,
    });
    expect(await overrideAgentRound(ADMIN, ROUND, PROPOSAL, REASON)).toMatchObject({
      status: 409,
    });
    expect(tellRoundReviewed).not.toHaveBeenCalled();
  });
});
