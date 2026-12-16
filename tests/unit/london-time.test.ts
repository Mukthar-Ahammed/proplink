import { describe, expect, it } from "vitest";

import {
  formatLondon,
  londonHour,
  londonLocalToUtc,
  toLondonLocalInput,
} from "@/lib/londonTime";

describe("UK time (ADR-084)", () => {
  it("converts winter (GMT) and summer (BST) wall-clock times", () => {
    expect(londonLocalToUtc("2026-12-01T10:30")?.toISOString()).toBe(
      "2026-12-01T10:30:00.000Z",
    );
    expect(londonLocalToUtc("2026-07-01T10:30")?.toISOString()).toBe(
      "2026-07-01T09:30:00.000Z",
    );
  });

  it("refuses the hour skipped when clocks go forward, and bad input", () => {
    expect(londonLocalToUtc("2026-03-29T01:30")).toBeNull();
    for (const bad of ["", "tomorrow", "2026-13-01T10:00", "2026-12-01 10:00"]) {
      expect(londonLocalToUtc(bad)).toBeNull();
    }
  });

  it("round-trips through the datetime-local format", () => {
    const instant = new Date("2026-07-15T17:45:00Z");
    expect(toLondonLocalInput(instant)).toBe("2026-07-15T18:45");
    expect(londonLocalToUtc(toLondonLocalInput(instant))).toEqual(instant);
    expect(londonHour(instant)).toBe(18);
    expect(formatLondon(instant)).toMatch(/15 Jul 2026.*18:45/);
  });
});
