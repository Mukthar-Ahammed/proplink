import { describe, expect, it } from "vitest";

import {
  allowanceLeft,
  callMonth,
  callPhase,
  callTier,
  joinState,
  joinWindow,
  timeProblem,
} from "@/services/calls/callRules";

/** ADR-105 (Brief v3.0 §9): the pure rules for booked calls. */
const start = new Date("2027-03-10T14:00:00Z");
const at = (iso: string) => new Date(iso);

describe("booked call rules", () => {
  it("opens the join window 5 minutes before and closes it 15 minutes after", () => {
    expect(joinWindow(start)).toEqual({
      opens: at("2027-03-10T13:55:00Z"),
      closes: at("2027-03-10T14:15:00Z"),
    });
    expect(joinState(start, at("2027-03-10T13:54:59Z"))).toBe("early");
    expect(joinState(start, at("2027-03-10T13:55:00Z"))).toBe("open");
    expect(joinState(start, at("2027-03-10T14:15:00Z"))).toBe("open");
    expect(joinState(start, at("2027-03-10T14:15:01Z"))).toBe("late");
  });

  it("refuses instant dialling and far-off times", () => {
    const now = at("2027-03-10T12:00:00Z");
    expect(timeProblem(at("2027-03-10T12:10:00Z"), now)).toMatch(/at least 15 minutes/);
    expect(timeProblem(at("2027-03-10T12:15:00Z"), now)).toBeNull();
    expect(timeProblem(at("2027-06-10T12:00:00Z"), now)).toMatch(
      /within the next 60 days/,
    );
    expect(timeProblem(new Date("nonsense"), now)).toMatch(/Choose a date/);
  });

  it("maps roles to the paying tier", () => {
    expect(callTier("AGENT", null)).toBe("AGENT");
    expect(callTier("SOLICITOR", null)).toBe("SOLICITOR");
    expect(callTier("INVESTOR", "LEAD_INVESTOR")).toBe("LEAD_INVESTOR");
    expect(callTier("INVESTOR", null)).toBe("CO_INVESTOR");
    expect(callTier("LANDLORD", null)).toBeNull();
    expect(callTier("BUYER", null)).toBeNull();
  });

  it("counts allowance by joined calls; no limit for non-paying roles; rejoin is free", () => {
    expect(allowanceLeft(4, 3)).toBe(true);
    expect(allowanceLeft(4, 4)).toBe(false);
    expect(allowanceLeft(4, 4, true)).toBe(true);
    expect(allowanceLeft(0, 0)).toBe(false);
    expect(allowanceLeft(null, 99)).toBe(true);
  });

  it("uses the UTC calendar month", () => {
    expect(callMonth(at("2027-03-31T23:59:59Z"))).toEqual({
      start: at("2027-03-01T00:00:00Z"),
      end: at("2027-04-01T00:00:00Z"),
    });
  });

  it("derives the phase from status, joins and the clock", () => {
    const base = { startsAt: start, joinedAAt: null, joinedBAt: null };
    const call = (
      status: "REQUESTED" | "ACCEPTED" | "DECLINED" | "CANCELLED",
      joins = {},
    ) => ({
      ...base,
      status,
      ...joins,
    });
    expect(callPhase(call("REQUESTED"), at("2027-03-10T10:00:00Z"))).toBe("requested");
    expect(callPhase(call("REQUESTED"), at("2027-03-10T14:00:00Z"))).toBe("expired");
    expect(callPhase(call("ACCEPTED"), at("2027-03-10T13:00:00Z"))).toBe("upcoming");
    expect(callPhase(call("ACCEPTED"), at("2027-03-10T14:05:00Z"))).toBe("joinable");
    expect(callPhase(call("ACCEPTED"), at("2027-03-10T15:00:00Z"))).toBe("missed");
    expect(
      callPhase(call("ACCEPTED", { joinedAAt: start }), at("2027-03-10T15:00:00Z")),
    ).toBe("missed");
    expect(
      callPhase(
        call("ACCEPTED", { joinedAAt: start, joinedBAt: start }),
        at("2027-03-10T15:00:00Z"),
      ),
    ).toBe("completed");
    expect(callPhase(call("DECLINED"), start)).toBe("declined");
    expect(callPhase(call("CANCELLED"), start)).toBe("cancelled");
  });
});
