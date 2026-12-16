import { describe, expect, it } from "vitest";

import { MockAiProvider } from "@/services/ai/mockAiProvider";
import {
  badgeKey,
  monthKey,
  monthRange,
  planBadges,
  rankBoard,
  type BadgeFacts,
} from "@/services/reputation/standingRules";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";
import { platformSettingsSchema } from "@/services/scoring/settingsSchema";

const facts = (over: Partial<BadgeFacts> = {}): BadgeFacts => ({
  completed: 0,
  onTime: 0,
  rating: null,
  penalised: false,
  monthlyTop: [],
  ...over,
});
const keys = (f: BadgeFacts) => planBadges(f, DEFAULT_PLATFORM_SETTINGS).map(badgeKey);

describe("badge rules (ADR-104)", () => {
  it("awards each milestone reached", () => {
    expect(keys(facts({ completed: 6 }))).toEqual(["MILESTONE:1:", "MILESTONE:5:"]);
    expect(keys(facts())).toEqual([]);
  });

  it("needs the thresholds for Top Rated, and loses it to an upheld complaint", () => {
    const rated = facts({ rating: { average: 4.5, count: 5 } });
    expect(keys(rated)).toContain("TOP_RATED:0:");
    expect(keys({ ...rated, rating: { average: 4.44, count: 5 } })).not.toContain(
      "TOP_RATED:0:",
    );
    expect(keys({ ...rated, rating: { average: 5, count: 4 } })).not.toContain(
      "TOP_RATED:0:",
    );
    expect(keys({ ...rated, penalised: true })).toEqual([]);
  });

  it("gives Fast Finisher for on-time projects unless penalised; milestones stay", () => {
    expect(keys(facts({ completed: 1, onTime: 1 }))).toEqual([
      "MILESTONE:1:",
      "FAST_FINISHER:0:",
    ]);
    expect(keys(facts({ completed: 1, onTime: 1, penalised: true }))).toEqual([
      "MILESTONE:1:",
    ]);
  });

  it("records a Monthly Top place per board and month", () => {
    expect(keys(facts({ monthlyTop: [{ board: "AGENT", month: 202703 }] }))).toEqual([
      "MONTHLY_TOP_10:202703:AGENT",
    ]);
  });
});

describe("leaderboard order", () => {
  it("ranks by completed projects, then rating, then reviews; ties share a rank", () => {
    const ranked = rankBoard([
      { profileId: "c", completed: 1, rating: { average: 5, count: 2 } },
      { profileId: "a", completed: 2, rating: null },
      { profileId: "b", completed: 1, rating: { average: 5, count: 2 } },
      { profileId: "d", completed: 1, rating: { average: 4, count: 9 } },
    ]);
    expect(ranked.map((row) => [row.profileId, row.rank])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 2],
      ["d", 4],
    ]);
  });

  it("uses UTC calendar months", () => {
    expect(monthKey(new Date("2027-03-31T23:30:00Z"))).toBe(202703);
    expect(monthRange(new Date("2027-12-10T00:00:00Z"))).toEqual({
      start: new Date("2027-12-01T00:00:00Z"),
      end: new Date("2028-01-01T00:00:00Z"),
    });
  });
});

describe("settings (ADR-104)", () => {
  it("reads settings stored before the new keys with their defaults", () => {
    const old = {
      ...DEFAULT_PLATFORM_SETTINGS,
      badges: { milestones: [1, 5], topRatedMinTenths: 40, topRatedMinReviews: 3 },
    } as Record<string, unknown>;
    delete old.complaints;
    delete old.perks;
    const parsed = platformSettingsSchema.parse(old);
    expect(parsed.badges.fastFinisherMinProjects).toBe(1);
    expect(parsed.badges.monthlyTopPlaces).toBe(10);
    expect(parsed.complaints.penaltyDays).toBe(365);
    expect(parsed.perks).toEqual({ earlyNoticeHours: 0, featuredProfiles: false });
  });
});

describe("mock review assistant", () => {
  it("flags insults and suggests a score from the text", async () => {
    const ai = new MockAiProvider();
    const bad = await ai.assessReview({
      rating: 5,
      body: "A liar, slow and rude.",
      subjectRole: "Agent",
    });
    expect(bad.assessment).toMatchObject({ abusive: true, suggestedRating: 1 });
    const good = await ai.assessReview({
      rating: 5,
      body: "Excellent, helpful and quick.",
      subjectRole: "Solicitor",
    });
    expect(good.assessment).toMatchObject({ abusive: false, suggestedRating: 5 });
  });
});
