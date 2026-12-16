import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mockDb = vi.hoisted(() => ({
  platformSettingsVersion: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
  },
  scoringRun: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  scoringAppeal: { create: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
  auditLog: { create: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ db: mockDb }));
const perms = vi.hoisted(() => ({ allowed: true }));
vi.mock("@/services/admin/permissions", () => ({
  hasAdminPermission: vi.fn(async () => perms.allowed),
}));

import { Prisma } from "@/generated/prisma/client";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
  updatePlatformSettings,
} from "@/services/scoring/platformSettings";
import {
  decideAppeal,
  effectiveWinner,
  explainOwnResult,
  fileAppeal,
  overrideRun,
  runCompetition,
} from "@/services/scoring/runs";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";

/** Developer Brief v3.0 §7, §12 (ADR-091): settings versions and stored, appealable runs. */
const ADMIN = { profileId: "admin-profile", legacyUserId: "admin-user" };
const ENTRIES = [
  { id: "p1", ownerId: "sol-1", values: { fee: 1000, reviews: 4 } },
  { id: "p2", ownerId: "sol-2", values: { fee: 2000, reviews: 5 } },
];

beforeEach(() => {
  vi.clearAllMocks();
  perms.allowed = true;
  mockDb.platformSettingsVersion.findFirst.mockResolvedValue(null);
});

describe("platform settings", () => {
  it("uses the built-in defaults as version 0 until an Admin saves", async () => {
    expect(await getPlatformSettings()).toEqual({
      version: 0,
      settings: DEFAULT_PLATFORM_SETTINGS,
    });
    expect(await getPlatformSettingsAt(0)).toEqual({
      version: 0,
      settings: DEFAULT_PLATFORM_SETTINGS,
    });
    expect(mockDb.platformSettingsVersion.findUnique).not.toHaveBeenCalled();
  });

  it("returns the latest saved version", async () => {
    const changed = structuredClone(DEFAULT_PLATFORM_SETTINGS);
    changed.weights.SOLICITOR = { fee: 50, reviews: 50 };
    mockDb.platformSettingsVersion.findFirst.mockResolvedValue({
      version: 7,
      settings: changed,
    });
    const current = await getPlatformSettings();
    expect(current.version).toBe(7);
    expect(current.settings.weights.SOLICITOR).toEqual({ fee: 50, reviews: 50 });
    expect(mockDb.platformSettingsVersion.findFirst).toHaveBeenCalledWith({
      orderBy: { version: "desc" },
    });
  });

  it("saves a new version and audits it", async () => {
    mockDb.platformSettingsVersion.create.mockResolvedValue({ version: 3 });
    const result = await updatePlatformSettings(
      ADMIN,
      DEFAULT_PLATFORM_SETTINGS,
      "  first save  ",
    );
    expect(result).toEqual({ ok: true, version: 3 });
    expect(mockDb.platformSettingsVersion.create.mock.calls[0][0].data).toMatchObject({
      note: "first save",
      createdBy: "admin-profile",
    });
    expect(mockDb.auditLog.create.mock.calls[0][0].data).toMatchObject({
      actorUserId: "admin-user",
      action: "PLATFORM_SETTINGS_UPDATED",
      entityId: "3",
    });
  });

  it("refuses an Admin without the permission and invalid values", async () => {
    perms.allowed = false;
    expect(await updatePlatformSettings(ADMIN, DEFAULT_PLATFORM_SETTINGS)).toMatchObject({
      ok: false,
      status: 403,
    });
    perms.allowed = true;
    const broken = structuredClone(DEFAULT_PLATFORM_SETTINGS);
    broken.weights.AGENT.fee = 99;
    expect(await updatePlatformSettings(ADMIN, broken)).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(mockDb.platformSettingsVersion.create).not.toHaveBeenCalled();
  });
});

describe("runCompetition", () => {
  it("scores with the current weights and stores inputs, weights and result", async () => {
    const result = await runCompetition({
      competition: "SOLICITOR",
      contextId: "project-1",
      entries: ENTRIES,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // p1: fee 100×60 + reviews 80×40 = 92; p2: 50×60 + 100×40 = 70.
    expect(result.outcome.results.map((item) => [item.id, item.total])).toEqual([
      ["p1", 92],
      ["p2", 70],
    ]);
    const stored = mockDb.scoringRun.create.mock.calls[0][0].data;
    expect(stored).toMatchObject({
      id: result.runId,
      competition: "SOLICITOR",
      contextId: "project-1",
      settingsVersion: 0,
      weights: { fee: 60, reviews: 40 },
      winnerEntryId: "p1",
    });
    expect(stored.entries).toEqual(ENTRIES);
  });

  it("keeps the weights a competition opened with after the settings change", async () => {
    const later = structuredClone(DEFAULT_PLATFORM_SETTINGS);
    later.weights.SOLICITOR = { fee: 0, reviews: 100 };
    mockDb.platformSettingsVersion.findFirst.mockResolvedValue({
      version: 2,
      settings: later,
    });
    const opened = structuredClone(DEFAULT_PLATFORM_SETTINGS);
    mockDb.platformSettingsVersion.findUnique.mockResolvedValue({
      version: 1,
      settings: opened,
    });

    const pinned = await runCompetition({
      competition: "SOLICITOR",
      contextId: "project-1",
      entries: ENTRIES,
      settingsVersion: 1,
    });
    expect(pinned.ok && pinned.outcome.winnerId).toBe("p1");
    expect(mockDb.scoringRun.create.mock.calls[0][0].data.settingsVersion).toBe(1);

    const fresh = await runCompetition({
      competition: "SOLICITOR",
      contextId: "project-2",
      entries: ENTRIES,
    });
    expect(fresh.ok && fresh.outcome.winnerId).toBe("p2");
  });

  it("stores nothing when the entries cannot be scored or the version is unknown", async () => {
    const duplicate = await runCompetition({
      competition: "SOLICITOR",
      contextId: "project-1",
      entries: [ENTRIES[0], ENTRIES[0]],
    });
    expect(duplicate).toMatchObject({ ok: false, status: 400 });
    mockDb.platformSettingsVersion.findUnique.mockResolvedValue(null);
    const unknown = await runCompetition({
      competition: "SOLICITOR",
      contextId: "project-1",
      entries: ENTRIES,
      settingsVersion: 99,
    });
    expect(unknown).toMatchObject({ ok: false, status: 409 });
    expect(mockDb.scoringRun.create).not.toHaveBeenCalled();
  });
});

const storedRun = (extra: Record<string, unknown> = {}) => ({
  id: "run-1",
  competition: "SOLICITOR",
  weights: { fee: 60, reviews: 40 },
  results: [
    {
      id: "p1",
      ownerId: "sol-1",
      rank: 1,
      total: 92,
      penalised: false,
      tied: false,
      breakdown: [],
    },
    {
      id: "p2",
      ownerId: "sol-2",
      rank: 2,
      total: 70,
      penalised: false,
      tied: false,
      breakdown: [],
    },
  ],
  winnerEntryId: "p1",
  overrideWinnerEntryId: null,
  overriddenAt: null,
  ...extra,
});

describe("overrideRun", () => {
  const override = { winnerEntryId: "p2", reason: "Proof of funds for p1 was withdrawn" };

  it("records the Admin's winner once, with a reason, and audits it", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    mockDb.scoringRun.updateMany.mockResolvedValue({ count: 1 });
    expect(await overrideRun(ADMIN, "run-1", override)).toEqual({ ok: true });
    expect(mockDb.scoringRun.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "run-1", overriddenAt: null },
      data: { overrideWinnerEntryId: "p2", overriddenBy: "admin-profile" },
    });
    expect(mockDb.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: "SCORING_RUN_OVERRIDDEN",
      metaJson: { from: "p1", to: "p2" },
    });
  });

  it("needs the permission, a real reason and an entry from the run", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    perms.allowed = false;
    expect(await overrideRun(ADMIN, "run-1", override)).toMatchObject({ status: 403 });
    perms.allowed = true;
    expect(
      await overrideRun(ADMIN, "run-1", { ...override, reason: "because" }),
    ).toMatchObject({ status: 400 });
    expect(
      await overrideRun(ADMIN, "run-1", { ...override, winnerEntryId: "p9" }),
    ).toMatchObject({ status: 400 });
    expect(
      await overrideRun(ADMIN, "run-1", { ...override, winnerEntryId: "p1" }),
    ).toMatchObject({ status: 400 });
    expect(mockDb.scoringRun.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a second override, including two Admins at once", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(
      storedRun({ overriddenAt: new Date() }),
    );
    expect(await overrideRun(ADMIN, "run-1", override)).toMatchObject({ status: 409 });
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    mockDb.scoringRun.updateMany.mockResolvedValue({ count: 0 });
    expect(await overrideRun(ADMIN, "run-1", override)).toMatchObject({ status: 409 });
    expect(mockDb.auditLog.create).not.toHaveBeenCalled();
  });

  it("makes the override the winner that counts", () => {
    expect(effectiveWinner({ winnerEntryId: "p1", overrideWinnerEntryId: null })).toBe(
      "p1",
    );
    expect(effectiveWinner({ winnerEntryId: "p1", overrideWinnerEntryId: "p2" })).toBe(
      "p2",
    );
  });
});

describe("explainOwnResult", () => {
  it("shows a member only their own result", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    const own = await explainOwnResult("sol-2", "run-1");
    expect(own).toMatchObject({
      entries: 2,
      won: false,
      overridden: false,
      result: { id: "p2", rank: 2 },
    });
    expect(JSON.stringify(own)).not.toContain("sol-1");
    expect(JSON.stringify(own)).not.toContain('"p1"');
  });

  it("returns nothing to someone who did not take part", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    expect(await explainOwnResult("stranger", "run-1")).toBeNull();
    mockDb.scoringRun.findUnique.mockResolvedValue(null);
    expect(await explainOwnResult("sol-1", "missing")).toBeNull();
  });

  it("reports the override to the new winner", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(
      storedRun({ overrideWinnerEntryId: "p2", overriddenAt: new Date() }),
    );
    expect(await explainOwnResult("sol-2", "run-1")).toMatchObject({
      won: true,
      overridden: true,
    });
  });
});

describe("appeals", () => {
  const reason = "My fixed fee was entered including VAT by mistake.";

  it("lets a participant appeal their own entry", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    const result = await fileAppeal("sol-2", "run-1", { reason });
    expect(result.ok).toBe(true);
    expect(mockDb.scoringAppeal.create.mock.calls[0][0].data).toMatchObject({
      runId: "run-1",
      appellantId: "sol-2",
      entryId: "p2",
      reason,
    });
  });

  it("refuses outsiders, short reasons and a second appeal", async () => {
    mockDb.scoringRun.findUnique.mockResolvedValue(storedRun());
    expect(await fileAppeal("stranger", "run-1", { reason })).toMatchObject({
      status: 403,
    });
    expect(await fileAppeal("sol-2", "run-1", { reason: "unfair" })).toMatchObject({
      status: 400,
    });
    mockDb.scoringAppeal.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    expect(await fileAppeal("sol-2", "run-1", { reason })).toMatchObject({ status: 409 });
  });

  it("lets an Admin decide an open appeal once, audited", async () => {
    mockDb.scoringAppeal.updateMany.mockResolvedValue({ count: 1 });
    const decision = { uphold: true, note: "Fee re-entered without VAT." };
    expect(await decideAppeal(ADMIN, "appeal-1", decision)).toEqual({ ok: true });
    expect(mockDb.scoringAppeal.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "appeal-1", status: "OPEN" },
      data: { status: "UPHELD", decidedBy: "admin-profile" },
    });
    expect(mockDb.auditLog.create.mock.calls[0][0].data.action).toBe(
      "SCORING_APPEAL_DECIDED",
    );

    mockDb.scoringAppeal.updateMany.mockResolvedValue({ count: 0 });
    expect(await decideAppeal(ADMIN, "appeal-1", decision)).toMatchObject({
      status: 404,
    });
    perms.allowed = false;
    expect(await decideAppeal(ADMIN, "appeal-1", decision)).toMatchObject({
      status: 403,
    });
  });
});
