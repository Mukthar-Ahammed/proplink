/**
 * Pure rules for booked calls (ADR-105; Brief v3.0 §9). Shared by the
 * service, the chat page and the unit tests.
 */

export const JOIN_OPENS_MINUTES_BEFORE = 5;
export const JOIN_CLOSES_MINUTES_AFTER = 15;
/** No instant dialling: a call is booked at least this far ahead. */
export const MIN_NOTICE_MINUTES = 15;
export const MAX_AHEAD_DAYS = 60;
export const CALL_DURATIONS = [15, 30, 45, 60] as const;

const MINUTE_MS = 60_000;

export type CallTier = "AGENT" | "LEAD_INVESTOR" | "CO_INVESTOR" | "SOLICITOR";

/** The join window: from 5 minutes before to 15 minutes after the start. */
export function joinWindow(startsAt: Date): { opens: Date; closes: Date } {
  return {
    opens: new Date(startsAt.getTime() - JOIN_OPENS_MINUTES_BEFORE * MINUTE_MS),
    closes: new Date(startsAt.getTime() + JOIN_CLOSES_MINUTES_AFTER * MINUTE_MS),
  };
}

export function joinState(startsAt: Date, now: Date): "early" | "open" | "late" {
  const { opens, closes } = joinWindow(startsAt);
  if (now < opens) return "early";
  if (now > closes) return "late";
  return "open";
}

/** Why a proposed time is refused, or null when it is fine. */
export function timeProblem(startsAt: Date, now: Date): string | null {
  if (Number.isNaN(startsAt.getTime())) return "Choose a date and time";
  if (startsAt.getTime() < now.getTime() + MIN_NOTICE_MINUTES * MINUTE_MS) {
    return `Choose a time at least ${MIN_NOTICE_MINUTES} minutes from now`;
  }
  if (startsAt.getTime() > now.getTime() + MAX_AHEAD_DAYS * 86_400_000) {
    return `Choose a time within the next ${MAX_AHEAD_DAYS} days`;
  }
  return null;
}

/** [start, end) of the UTC calendar month containing `date`. */
export function callMonth(date: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)),
    end: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)),
  };
}

/**
 * The paying tier whose monthly limit applies. Landlords, Buyers and Admins
 * pay nothing and have no limit of their own: the other person's applies.
 */
export function callTier(
  role: string,
  investorAudience: "LEAD_INVESTOR" | "CO_INVESTOR" | null,
): CallTier | null {
  if (role === "AGENT") return "AGENT";
  if (role === "SOLICITOR") return "SOLICITOR";
  if (role === "INVESTOR") return investorAudience ?? "CO_INVESTOR";
  return null;
}

/**
 * Whether one more counted call fits. A call counts only when both people
 * joined, so `used` is the number of such calls this month; a call already
 * counted may always be rejoined.
 */
export function allowanceLeft(
  limit: number | null,
  used: number,
  alreadyCounted = false,
): boolean {
  if (limit === null || alreadyCounted) return true;
  return used < limit;
}

export type CallPhase =
  | "requested"
  | "upcoming"
  | "joinable"
  | "completed"
  | "missed"
  | "expired"
  | "declined"
  | "cancelled";

/** What a call is, from its stored status, the joins and the clock. */
export function callPhase(
  call: {
    status: "REQUESTED" | "ACCEPTED" | "DECLINED" | "CANCELLED";
    startsAt: Date;
    joinedAAt: Date | null;
    joinedBAt: Date | null;
  },
  now: Date,
): CallPhase {
  if (call.status === "DECLINED") return "declined";
  if (call.status === "CANCELLED") return "cancelled";
  if (call.status === "REQUESTED") {
    // A request nobody answered before its time has passed.
    return now >= call.startsAt ? "expired" : "requested";
  }
  const state = joinState(call.startsAt, now);
  if (state === "early") return "upcoming";
  if (state === "open") return "joinable";
  return call.joinedAAt && call.joinedBAt ? "completed" : "missed";
}
