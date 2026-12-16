import { describe, expect, it } from "vitest";

import {
  COMPETITION_KINDS,
  COMPETITIONS,
  scoreCompetition,
  weightsProblem,
  type ScoreEntry,
} from "@/services/scoring/engine";
import {
  DEFAULT_PLATFORM_SETTINGS,
  platformSettingsSchema,
  readPlatformSettings,
} from "@/services/scoring/settingsSchema";

/** Developer Brief v3.0 §7 (ADR-091): one explainable engine for every competition. */
const AGENT = DEFAULT_PLATFORM_SETTINGS.weights.AGENT;
const agent = (
  id: string,
  reviews: number | null,
  fee: number,
  valuation: number,
  timeline: number,
  extra: Partial<ScoreEntry> = {},
): ScoreEntry => ({ id, values: { reviews, fee, valuation, timeline }, ...extra });

describe("default weights", () => {
  it("are the brief's suggestions for agents and lead investors", () => {
    expect(AGENT).toEqual({ reviews: 30, fee: 30, valuation: 25, timeline: 15 });
    expect(DEFAULT_PLATFORM_SETTINGS.weights.LEAD_INVESTOR).toEqual({
      return: 35,
      timeline: 25,
      fundsAndRecord: 25,
      reviews: 15,
    });
  });

  it("are valid for every competition", () => {
    for (const kind of COMPETITION_KINDS) {
      expect(weightsProblem(kind, DEFAULT_PLATFORM_SETTINGS.weights[kind])).toBeNull();
    }
    expect(platformSettingsSchema.safeParse(DEFAULT_PLATFORM_SETTINGS).success).toBe(
      true,
    );
  });
});

describe("weightsProblem", () => {
  it("rejects weights that do not add up to 100", () => {
    expect(weightsProblem("AGENT", { ...AGENT, fee: 31 })).toMatch(/add up to 100/);
  });
  it("rejects missing, extra, fractional and negative weights", () => {
    expect(weightsProblem("SOLICITOR", { fee: 100 })).toMatch(/exactly/);
    expect(weightsProblem("SOLICITOR", { fee: 60, reviews: 40, speed: 0 })).toMatch(
      /exactly/,
    );
    expect(weightsProblem("SOLICITOR", { fee: 59.5, reviews: 40.5 })).toMatch(
      /whole number/,
    );
    expect(weightsProblem("SOLICITOR", { fee: 110, reviews: -10 })).toMatch(
      /whole number/,
    );
  });
});

describe("scoreCompetition", () => {
  it("gives a single perfect entry 100", () => {
    const outcome = scoreCompetition("AGENT", AGENT, [agent("a", 5, 1000, 160_000, 6)]);
    expect(outcome.results[0].total).toBe(100);
    expect(outcome.winnerId).toBe("a");
  });

  it("scores each factor by its rule and adds weighted points", () => {
    const outcome = scoreCompetition("AGENT", AGENT, [
      agent("cheap", 4, 1000, 160_000, 6),
      agent("dear", 5, 2000, 160_000, 12),
    ]);
    const cheap = outcome.results.find((result) => result.id === "cheap")!;
    const dear = outcome.results.find((result) => result.id === "dear")!;
    // cheap: reviews 4/5 = 80 → 24; fee best → 30; valuation at median → 25; timeline best → 15.
    expect(cheap.total).toBe(94);
    // dear: reviews 30; fee 1000/2000 = 50 → 15; valuation 25; timeline 6/12 = 50 → 7.5.
    expect(dear.total).toBe(77.5);
    expect(cheap.breakdown.map((part) => part.points)).toEqual([24, 30, 25, 15]);
    expect(outcome.results.map((result) => result.rank)).toEqual([1, 2]);
    expect(outcome.winnerId).toBe("cheap");
  });

  it("marks valuations by closeness to the middle, so inflating does not win", () => {
    const outcome = scoreCompetition(
      "AGENT",
      { reviews: 0, fee: 0, valuation: 100, timeline: 0 },
      [
        agent("low", 5, 1, 150_000, 1),
        agent("middle", 5, 1, 160_000, 1),
        agent("inflated", 5, 1, 240_000, 1),
      ],
    );
    expect(outcome.results.map((result) => result.id)).toEqual([
      "middle",
      "low",
      "inflated",
    ]);
    expect(outcome.results[2].total).toBe(50);
  });

  it("gives a member with no reviews half marks, not zero", () => {
    const outcome = scoreCompetition("SOLICITOR", { fee: 0, reviews: 100 }, [
      { id: "new", values: { fee: 100, reviews: null } },
      { id: "poor", values: { fee: 100, reviews: 2 } },
    ]);
    expect(outcome.results[0]).toMatchObject({ id: "new", total: 50 });
    expect(outcome.results[0].breakdown[1].value).toBeNull();
    expect(outcome.results[1].total).toBe(40);
  });

  it("gives zero for a missing factor that must be supplied", () => {
    const outcome = scoreCompetition("SOLICITOR", { fee: 100, reviews: 0 }, [
      { id: "none", values: { reviews: 5 } },
      { id: "some", values: { fee: 500, reviews: 5 } },
    ]);
    expect(outcome.results.map((result) => [result.id, result.total])).toEqual([
      ["some", 100],
      ["none", 0],
    ]);
  });

  it("places an entry with an upheld complaint behind every clean one", () => {
    const outcome = scoreCompetition("AGENT", AGENT, [
      agent("best-but-penalised", 5, 1000, 160_000, 6, { penalised: true }),
      agent("clean", 3, 2000, 160_000, 12),
    ]);
    expect(outcome.winnerId).toBe("clean");
    expect(outcome.results[1]).toMatchObject({
      id: "best-but-penalised",
      penalised: true,
      rank: 2,
    });
    expect(outcome.results[1].total).toBeGreaterThan(outcome.results[0].total);
  });

  it("breaks an exact tie by the tie-break, lowest first, then by id", () => {
    const tied = (id: string, tieBreak?: number): ScoreEntry => ({
      id,
      values: { fee: 500, reviews: 4 },
      tieBreak,
    });
    const weights = DEFAULT_PLATFORM_SETTINGS.weights.SOLICITOR;
    const outcome = scoreCompetition("SOLICITOR", weights, [
      tied("recent", 300),
      tied("never-b"),
      tied("longest-ago", 100),
      tied("never-a"),
    ]);
    expect(outcome.results.map((result) => result.id)).toEqual([
      "longest-ago",
      "recent",
      "never-a",
      "never-b",
    ]);
    expect(outcome.results.every((result) => result.tied)).toBe(true);
  });

  it("gives the same ranking whatever order the entries arrive in", () => {
    const entries = [
      agent("a", 4.2, 1500, 158_000, 7),
      agent("b", null, 1200, 171_000, 9),
      agent("c", 3.9, 1100, 149_000, 5),
      agent("d", 5, 2100, 162_000, 6),
    ];
    const forward = scoreCompetition("AGENT", AGENT, entries);
    const backward = scoreCompetition("AGENT", AGENT, [...entries].reverse());
    expect(backward.results).toEqual(forward.results);
    expect(forward.results.some((result) => result.tied)).toBe(false);
    for (const result of forward.results) {
      expect(result.total).toBeGreaterThanOrEqual(0);
      expect(result.total).toBeLessThanOrEqual(100);
      const points = result.breakdown.reduce((sum, part) => sum + part.points, 0);
      expect(Math.abs(points - result.total)).toBeLessThan(0.03);
    }
  });

  it("handles zero values without dividing by zero", () => {
    const outcome = scoreCompetition("SOLICITOR", { fee: 100, reviews: 0 }, [
      { id: "free", values: { fee: 0 } },
      { id: "paid", values: { fee: 500 } },
    ]);
    expect(outcome.results.map((result) => [result.id, result.total])).toEqual([
      ["free", 100],
      ["paid", 0],
    ]);
  });

  it("returns no winner when there are no entries", () => {
    expect(
      scoreCompetition("CO_INVESTOR", DEFAULT_PLATFORM_SETTINGS.weights.CO_INVESTOR, []),
    ).toMatchObject({
      results: [],
      winnerId: null,
    });
  });

  it("refuses bad weights, duplicate ids and invalid values", () => {
    expect(() => scoreCompetition("AGENT", { ...AGENT, fee: 1 }, [])).toThrow(
      /add up to 100/,
    );
    expect(() =>
      scoreCompetition("AGENT", AGENT, [agent("a", 5, 1, 1, 1), agent("a", 5, 1, 1, 1)]),
    ).toThrow(/unique/);
    expect(() => scoreCompetition("AGENT", AGENT, [agent("a", 5, -1, 1, 1)])).toThrow(
      /invalid fee/,
    );
    expect(() =>
      scoreCompetition("AGENT", AGENT, [agent("a", 5, Number.NaN, 1, 1)]),
    ).toThrow(/invalid fee/);
  });

  it("keeps the owner on each result for appeals", () => {
    const outcome = scoreCompetition("AGENT", AGENT, [
      agent("a", 5, 1, 1, 1, { ownerId: "profile-1" }),
    ]);
    expect(outcome.results[0].ownerId).toBe("profile-1");
  });

  it("has an explanation for every factor", () => {
    for (const kind of COMPETITION_KINDS) {
      for (const factor of COMPETITIONS[kind].factors) {
        expect(factor.explain.length).toBeGreaterThan(20);
      }
    }
  });
});

describe("platform settings schema", () => {
  it("coerces form strings and rejects weights that do not add up", () => {
    const form = structuredClone(DEFAULT_PLATFORM_SETTINGS) as unknown as Record<
      string,
      never
    >;
    const asStrings = JSON.parse(JSON.stringify(form), (_key, value) =>
      typeof value === "number" ? String(value) : value,
    );
    expect(platformSettingsSchema.parse(asStrings)).toEqual(DEFAULT_PLATFORM_SETTINGS);

    asStrings.weights.AGENT.fee = "40";
    const result = platformSettingsSchema.safeParse(asStrings);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(
      /Agents: Weights must add up to 100/,
    );
  });

  it("rejects out-of-range values and milestones that do not go up", () => {
    const bad = (change: (settings: typeof DEFAULT_PLATFORM_SETTINGS) => void) => {
      const copy = structuredClone(DEFAULT_PLATFORM_SETTINGS);
      change(copy);
      return platformSettingsSchema.safeParse(copy).success;
    };
    expect(bad((s) => (s.windows.agentHours = 2))).toBe(false);
    expect(bad((s) => (s.valuationGapBasisPoints = 0))).toBe(false);
    expect(bad((s) => (s.callsPerMonth.AGENT = -1))).toBe(false);
    expect(bad((s) => (s.badges.milestones = [5, 1]))).toBe(false);
    expect(bad((s) => (s.badges.milestones = [1, 1]))).toBe(false);
    expect(bad((s) => (s.windows.agentHours = 24))).toBe(true);
  });

  it("falls back to the defaults when the stored value is unreadable", () => {
    expect(readPlatformSettings({ weights: "nonsense" })).toEqual(
      DEFAULT_PLATFORM_SETTINGS,
    );
    expect(readPlatformSettings(null)).toEqual(DEFAULT_PLATFORM_SETTINGS);
  });
});
