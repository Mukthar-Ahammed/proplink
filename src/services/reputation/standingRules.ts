import type { PlatformSettings } from "@/services/scoring/settingsSchema";

/**
 * Pure rules for badges and leaderboards (ADR-104). Shared by the server
 * job, the pages and the unit tests.
 */

export type BoardKind = "AGENT" | "SOLICITOR" | "LEAD_INVESTOR";
type Kind = "MILESTONE" | "FAST_FINISHER" | "TOP_RATED" | "MONTHLY_TOP_10";

export type BadgeFacts = {
  completed: number;
  onTime: number;
  rating: { average: number; count: number } | null;
  /** An upheld complaint inside the penalty window. */
  penalised: boolean;
  monthlyTop: { board: BoardKind; month: number }[];
};

export type PlannedBadge = { kind: Kind; level: number; board: string | null };

/** yyyymm for the month containing `date` (UTC). */
export function monthKey(date: Date): number {
  return date.getUTCFullYear() * 100 + date.getUTCMonth() + 1;
}

/** [start, end) of the UTC calendar month containing `date`. */
export function monthRange(date: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return { start, end };
}

export function badgeKey(badge: { kind: string; level: number; board: string | null }) {
  return `${badge.kind}:${badge.level}:${badge.board ?? ""}`;
}

/**
 * The badges a member's facts earn:
 * - a milestone for each threshold reached (completed projects);
 * - Fast Finisher: enough projects sold within the Lead's planned timeline;
 * - Top Rated: average and count at the thresholds, and no upheld complaint;
 * - Monthly Top: a top place on last month's board (penalised members are
 *   already left off the board).
 * An upheld complaint also withholds Fast Finisher; milestones are facts.
 */
export function planBadges(
  facts: BadgeFacts,
  settings: PlatformSettings,
): PlannedBadge[] {
  const out: PlannedBadge[] = [];
  for (const level of settings.badges.milestones) {
    if (facts.completed >= level) out.push({ kind: "MILESTONE", level, board: null });
  }
  if (!facts.penalised && facts.onTime >= settings.badges.fastFinisherMinProjects) {
    out.push({ kind: "FAST_FINISHER", level: 0, board: null });
  }
  if (
    !facts.penalised &&
    facts.rating &&
    facts.rating.count >= settings.badges.topRatedMinReviews &&
    Math.round(facts.rating.average * 10) >= settings.badges.topRatedMinTenths
  ) {
    out.push({ kind: "TOP_RATED", level: 0, board: null });
  }
  for (const top of facts.monthlyTop) {
    out.push({ kind: "MONTHLY_TOP_10", level: top.month, board: top.board });
  }
  return out;
}

export type BoardRow = {
  profileId: string;
  completed: number;
  rating: { average: number; count: number } | null;
};

/**
 * Board order: more completed projects, then higher average rating, then
 * more reviews, then profile id (stable). Equal rows share a rank.
 */
export function rankBoard(rows: BoardRow[]): (BoardRow & { rank: number })[] {
  const sorted = [...rows].sort((a, b) => {
    if (a.completed !== b.completed) return b.completed - a.completed;
    const avgA = a.rating?.average ?? 0;
    const avgB = b.rating?.average ?? 0;
    if (avgA !== avgB) return avgB - avgA;
    const countA = a.rating?.count ?? 0;
    const countB = b.rating?.count ?? 0;
    if (countA !== countB) return countB - countA;
    return a.profileId < b.profileId ? -1 : 1;
  });
  const same = (a: BoardRow, b: BoardRow) =>
    a.completed === b.completed &&
    (a.rating?.average ?? 0) === (b.rating?.average ?? 0) &&
    (a.rating?.count ?? 0) === (b.rating?.count ?? 0);
  let rank = 0;
  return sorted.map((row, index) => {
    if (index === 0 || !same(sorted[index - 1]!, row)) rank = index + 1;
    return { ...row, rank };
  });
}
