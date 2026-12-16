import "server-only";

import { randomUUID } from "node:crypto";

import {
  BadgeKind,
  InvestorProjectStatus,
  LeadProposalStatus,
  PledgeState,
  ProfileVisibility,
  ProjectSaleStatus,
  ProjectSolicitorStatus,
  Role,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { penalisedProfiles } from "@/services/reputation/complaints";
import { ratingSummaries, type RatingSummary } from "@/services/reviews/reviews";
import { getPlatformSettings } from "@/services/scoring/platformSettings";
import {
  DEFAULT_PLATFORM_SETTINGS,
  type PlatformSettings,
} from "@/services/scoring/settingsSchema";

import {
  badgeKey,
  monthKey,
  monthRange,
  planBadges,
  rankBoard,
  type BadgeFacts,
  type BoardKind,
  type BoardRow,
  type PlannedBadge,
} from "./standingRules";

/**
 * Reputation from system data only (ADR-104; Brief §5, §7, §10): completed
 * projects, Fast Finisher, Top Rated and monthly leaderboards. Members
 * cannot edit any of it. A daily job (`/api/jobs/badges`) reconciles the
 * badges: it awards what now holds and revokes what no longer does (for
 * example Top Rated after an upheld complaint).
 */

const SERVED = [ProjectSolicitorStatus.ACTIVE, ProjectSolicitorStatus.CLOSED];
const COMPLETED: readonly InvestorProjectStatus[] = [
  InvestorProjectStatus.COMPLETED,
  InvestorProjectStatus.LISTED_FOR_SALE,
  InvestorProjectStatus.SOLD,
];
const WEEK_MS = 7 * 86_400_000;

async function currentSettings(): Promise<PlatformSettings> {
  const current = await getPlatformSettings().catch(() => null);
  return current?.settings ?? DEFAULT_PLATFORM_SETTINGS;
}

type ProjectFacts = {
  id: string;
  status: InvestorProjectStatus;
  agentId: string;
  leadId: string | null;
  coIds: string[];
  solicitorIds: string[];
  soldOn: Date | null;
  /** Sold within the Lead's planned timeline (competition Leads only). */
  onTime: boolean;
};

/** Completed projects with who worked on them. */
async function completedProjects(where: object = {}): Promise<ProjectFacts[]> {
  const rows = await db.investorProject.findMany({
    where: { status: { in: [...COMPLETED] }, ...where },
    select: {
      id: true,
      status: true,
      agentId: true,
      leadInvestorId: true,
      leadConfirmedAt: true,
      pledges: { where: { status: PledgeState.BINDING }, select: { investorId: true } },
      solicitors: {
        where: { status: { in: SERVED }, profileId: { not: null } },
        select: { profileId: true },
      },
      sale: { select: { status: true, soldOn: true } },
      leadProposals: {
        where: { status: LeadProposalStatus.CONFIRMED },
        select: { timelineWeeks: true },
        take: 1,
      },
    },
  });
  return rows.map((row) => {
    const soldOn =
      row.sale?.status === ProjectSaleStatus.CONFIRMED ? row.sale.soldOn : null;
    const weeks = row.leadProposals[0]?.timelineWeeks;
    const onTime = Boolean(
      soldOn &&
      weeks &&
      row.leadConfirmedAt &&
      soldOn.getTime() <= row.leadConfirmedAt.getTime() + weeks * WEEK_MS,
    );
    return {
      id: row.id,
      status: row.status,
      agentId: row.agentId,
      leadId: row.leadInvestorId,
      coIds: [
        ...new Set(
          row.pledges
            .map((pledge) => pledge.investorId)
            .filter((id) => id !== row.leadInvestorId),
        ),
      ],
      solicitorIds: [
        ...new Set(row.solicitors.flatMap((s) => (s.profileId ? [s.profileId] : []))),
      ],
      soldOn,
      onTime,
    };
  });
}

function participants(project: ProjectFacts): string[] {
  return [
    ...new Set([
      project.agentId,
      ...(project.leadId ? [project.leadId] : []),
      ...project.coIds,
      ...project.solicitorIds,
    ]),
  ];
}

// ── Leaderboards ─────────────────────────────────────────────────────────

export type LeaderboardEntry = {
  rank: number;
  profileId: string;
  /** What the public sees: a name for Agents and Solicitors, an anonymous ID for Leads. */
  label: string;
  publicId: string | null;
  completed: number;
  rating: RatingSummary | null;
};

async function boardRows(board: BoardKind, month: Date, now: Date): Promise<BoardRow[]> {
  const { start, end } = monthRange(month);
  const projects = await completedProjects({
    status: InvestorProjectStatus.SOLD,
    sale: { status: ProjectSaleStatus.CONFIRMED, soldOn: { gte: start, lt: end } },
  });
  const counts = new Map<string, number>();
  for (const project of projects) {
    const ids =
      board === "AGENT"
        ? [project.agentId]
        : board === "LEAD_INVESTOR"
          ? project.leadId
            ? [project.leadId]
            : []
          : project.solicitorIds;
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const ids = [...counts.keys()];
  if (ids.length === 0) return [];
  const [active, ratings, penalised] = await Promise.all([
    db.profile.findMany({
      where: { id: { in: ids }, active: true },
      select: { id: true },
    }),
    ratingSummaries(ids),
    penalisedProfiles(ids, now),
  ]);
  const live = new Set(active.map((row) => row.id));
  return ids
    .filter((id) => live.has(id) && !penalised.has(id))
    .map((id) => ({
      profileId: id,
      completed: counts.get(id) ?? 0,
      rating: ratings.get(id) ?? null,
    }));
}

/**
 * The monthly board for Agents, Solicitors or Lead Investors (Brief §7,
 * §10): projects whose sale was confirmed that month, then rating. Members
 * with an upheld complaint are left out. Never shows an email or phone, and
 * never a Lead's name: Leads appear by their anonymous platform ID, and not
 * at all if their profile is private.
 */
export async function monthlyLeaderboard(
  board: BoardKind,
  month: Date,
  options: { take?: number; now?: Date } = {},
): Promise<LeaderboardEntry[]> {
  const now = options.now ?? new Date();
  const ranked = rankBoard(await boardRows(board, month, now));
  const ids = ranked.map((row) => row.profileId);
  if (ids.length === 0) return [];
  const people = await db.profile.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      name: true,
      userProfile: { select: { publicId: true, visibility: true } },
      solicitorAppointments: {
        select: { firm: true },
        orderBy: { invitedAt: "desc" },
        take: 1,
      },
    },
  });
  const byId = new Map(people.map((person) => [person.id, person]));
  const entries: LeaderboardEntry[] = [];
  for (const row of ranked) {
    const person = byId.get(row.profileId);
    if (!person) continue;
    const visibility = person.userProfile?.visibility;
    let label: string;
    let publicId = person.userProfile?.publicId ?? null;
    if (board === "LEAD_INVESTOR") {
      if (visibility === ProfileVisibility.PRIVATE || !publicId) {
        label = "Private investor";
        publicId = null;
      } else {
        label = `Investor ${publicId}`;
      }
    } else if (board === "SOLICITOR") {
      const firm = person.solicitorAppointments[0]?.firm;
      label = firm
        ? `${person.name ?? "Solicitor"}, ${firm}`
        : (person.name ?? "Solicitor");
    } else {
      label = person.name ?? "Agent";
    }
    entries.push({
      rank: row.rank,
      profileId: row.profileId,
      label,
      publicId,
      completed: row.completed,
      rating: row.rating,
    });
    if (options.take && entries.length >= options.take) break;
  }
  return entries;
}

// ── Badges ───────────────────────────────────────────────────────────────

/** Facts per profile, from completed projects, ratings and complaints. */
async function badgeFacts(
  now: Date,
  settings: PlatformSettings,
): Promise<Map<string, BadgeFacts>> {
  const projects = await completedProjects();
  const facts = new Map<string, BadgeFacts>();
  const factsFor = (id: string) => {
    let found = facts.get(id);
    if (!found) {
      found = { completed: 0, onTime: 0, rating: null, penalised: false, monthlyTop: [] };
      facts.set(id, found);
    }
    return found;
  };
  for (const project of projects) {
    for (const id of participants(project)) factsFor(id).completed += 1;
    if (project.onTime) {
      // Speed is the Agent's, the Lead's and the Solicitor's work.
      for (const id of new Set([
        project.agentId,
        ...(project.leadId ? [project.leadId] : []),
        ...project.solicitorIds,
      ])) {
        factsFor(id).onTime += 1;
      }
    }
  }
  // Everyone with published reviews can be Top Rated, with or without projects.
  const reviewed = await db.review.groupBy({
    by: ["subjectId"],
    where: { status: "PUBLISHED" },
    _count: { subjectId: true },
  });
  for (const row of reviewed) factsFor(row.subjectId);
  const ids = [...facts.keys()];
  const [ratings, penalised] = await Promise.all([
    ratingSummaries(ids),
    penalisedProfiles(ids, now, settings.complaints.penaltyDays),
  ]);
  for (const id of ids) {
    const entry = factsFor(id);
    entry.rating = ratings.get(id) ?? null;
    entry.penalised = penalised.has(id);
  }
  // Monthly Top: last calendar month's boards.
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  for (const board of ["AGENT", "SOLICITOR", "LEAD_INVESTOR"] as const) {
    const ranked = rankBoard(await boardRows(board, lastMonth, now));
    for (const row of ranked.slice(0, settings.badges.monthlyTopPlaces)) {
      factsFor(row.profileId).monthlyTop.push({ board, month: monthKey(lastMonth) });
    }
  }
  return facts;
}

export type BadgeRunResult = { awarded: number; revoked: number; profiles: number };

/**
 * Awards every badge that now holds and revokes every one that no longer
 * does. Idempotent; safe to run repeatedly. Monthly Top badges for earlier
 * months are history and stay.
 */
export async function reconcileBadges(now: Date = new Date()): Promise<BadgeRunResult> {
  const settings = await currentSettings();
  const facts = await badgeFacts(now, settings);
  const live = await db.memberBadge.findMany({
    where: { revokedAt: null },
    select: { id: true, profileId: true, kind: true, level: true, board: true },
  });
  const currentMonth = monthKey(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)),
  );
  const wanted = new Map<string, PlannedBadge & { profileId: string }>();
  for (const [profileId, fact] of facts) {
    for (const badge of planBadges(fact, settings)) {
      wanted.set(`${profileId}:${badgeKey(badge)}`, { ...badge, profileId });
    }
  }
  const have = new Map(
    live.map((badge) => [`${badge.profileId}:${badgeKey(badge)}`, badge]),
  );

  let awarded = 0;
  let revoked = 0;
  for (const [key, badge] of wanted) {
    if (have.has(key)) continue;
    try {
      await db.memberBadge.create({
        data: {
          id: randomUUID(),
          profileId: badge.profileId,
          kind: badge.kind,
          level: badge.level,
          board: badge.board,
          awardedAt: now,
        },
      });
      awarded += 1;
    } catch (error) {
      // A concurrent run awarded it first (unique live badge).
      if (!(error instanceof Error && /Unique constraint|23505/.test(error.message))) {
        throw error;
      }
    }
  }
  for (const [key, badge] of have) {
    if (wanted.has(key)) continue;
    // Earlier months' Monthly Top badges are history, not a live condition.
    if (badge.kind === BadgeKind.MONTHLY_TOP_10 && badge.level < currentMonth) continue;
    const fact = facts.get(badge.profileId);
    const reason =
      fact?.penalised && badge.kind !== BadgeKind.MILESTONE
        ? "An upheld complaint"
        : "The condition no longer holds";
    const changed = await db.memberBadge.updateMany({
      where: { id: badge.id, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
    revoked += changed.count;
  }
  console.info(
    JSON.stringify({
      event: "badges.reconciled",
      awarded,
      revoked,
      profiles: facts.size,
    }),
  );
  return { awarded, revoked, profiles: facts.size };
}

export type BadgeView = {
  kind: BadgeKind;
  level: number;
  board: string | null;
  label: string;
  awardedAt: Date;
};

const BOARD_LABEL: Record<string, string> = {
  AGENT: "Agents",
  SOLICITOR: "Solicitors",
  LEAD_INVESTOR: "Lead Investors",
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function badgeLabel(badge: {
  kind: BadgeKind;
  level: number;
  board: string | null;
}) {
  switch (badge.kind) {
    case BadgeKind.MILESTONE:
      return `${badge.level} completed ${badge.level === 1 ? "project" : "projects"}`;
    case BadgeKind.FAST_FINISHER:
      return "Fast Finisher";
    case BadgeKind.TOP_RATED:
      return "Top Rated";
    case BadgeKind.MONTHLY_TOP_10: {
      const year = Math.floor(badge.level / 100);
      const month = MONTHS[(badge.level % 100) - 1] ?? "";
      return `Monthly Top · ${BOARD_LABEL[badge.board ?? ""] ?? ""} · ${month} ${year}`;
    }
  }
}

/** Live badges per profile, highest milestone only, newest first. */
export async function badgesFor(
  profileIds: readonly string[],
): Promise<Map<string, BadgeView[]>> {
  const ids = [...new Set(profileIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.memberBadge.findMany({
    where: { profileId: { in: ids }, revokedAt: null },
    select: { profileId: true, kind: true, level: true, board: true, awardedAt: true },
    orderBy: { awardedAt: "desc" },
  });
  const out = new Map<string, BadgeView[]>();
  for (const id of ids) {
    const mine = rows.filter((row) => row.profileId === id);
    const topMilestone = Math.max(
      0,
      ...mine.filter((row) => row.kind === BadgeKind.MILESTONE).map((row) => row.level),
    );
    out.set(
      id,
      mine
        .filter((row) => row.kind !== BadgeKind.MILESTONE || row.level === topMilestone)
        .map((row) => ({ ...row, label: badgeLabel(row) })),
    );
  }
  return out;
}

// ── Achievements (Brief §5) ──────────────────────────────────────────────

export type Achievements = {
  completed: number;
  badges: BadgeView[];
  rating: RatingSummary | null;
  /** This month's and last month's place on the member's board, if any. */
  ranks: { board: BoardKind; month: string; rank: number | null }[];
  featured: boolean;
};

const BOARD_FOR: Partial<Record<Role, BoardKind>> = {
  [Role.AGENT]: "AGENT",
  [Role.SOLICITOR]: "SOLICITOR",
  [Role.INVESTOR]: "LEAD_INVESTOR",
};

export async function achievementsFor(
  profileId: string,
  role: Role,
  now: Date = new Date(),
): Promise<Achievements> {
  const projects = await completedProjects(
    role === Role.LANDLORD
      ? // A Landlord's achievement is projects completed on their listings.
        { listing: { ownerId: profileId } }
      : {
          OR: [
            { agentId: profileId },
            { leadInvestorId: profileId },
            { pledges: { some: { investorId: profileId, status: PledgeState.BINDING } } },
            { solicitors: { some: { profileId, status: { in: SERVED } } } },
          ],
        },
  );
  const [badges, ratings, featured] = await Promise.all([
    badgesFor([profileId]),
    ratingSummaries([profileId]),
    isFeatured(profileId),
  ]);
  const board = BOARD_FOR[role];
  const ranks: Achievements["ranks"] = [];
  if (board) {
    for (const offset of [0, 1]) {
      const month = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1),
      );
      const ranked = rankBoard(await boardRows(board, month, now));
      ranks.push({
        board,
        month: `${MONTHS[month.getUTCMonth()]} ${month.getUTCFullYear()}`,
        rank: ranked.find((row) => row.profileId === profileId)?.rank ?? null,
      });
    }
  }
  return {
    completed: projects.length,
    badges: badges.get(profileId) ?? [],
    rating: ratings.get(profileId) ?? null,
    ranks,
    featured,
  };
}

// ── Subscriber perks (Brief §7, §10, Proposed) ───────────────────────────

/** Whether `perks.featuredProfiles` is on and the member has a paid subscription. */
export async function isFeatured(profileId: string): Promise<boolean> {
  const settings = await currentSettings();
  if (!settings.perks.featuredProfiles) return false;
  const { subscriptionState } = await import("@/services/billing/subscriptions");
  const profile = await db.profile.findUnique({
    where: { id: profileId },
    select: { id: true, role: true, active: true },
  });
  if (!profile?.active) return false;
  const state = await subscriptionState({
    profileId: profile.id,
    role: profile.role,
  }).catch(() => null);
  // A real, paid subscription: roles that need none are not featured.
  return state?.state === "active" || state?.state === "grace";
}
