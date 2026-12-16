import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import {
  AdminPermission,
  AgentCompetitionStatus,
  AgentProposalStatus,
  LandlordListingStatus,
  MandateStatus,
  Role,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  tellRoundReviewed,
  tellRoundScored,
  tellShortlisted,
} from "@/services/landlord/agentRoundNotices";
import type { LandlordActor, ServiceResult } from "@/services/landlord/listings";
import { applyPenalties } from "@/services/reputation/complaints";
import { ratingSummaries } from "@/services/reviews/reviews";
import {
  scoreCompetition,
  type FactorScore,
  type ScoreEntry,
  type ScoreResult,
} from "@/services/scoring/engine";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
  type AdminActor,
} from "@/services/scoring/platformSettings";
import { explainOwnResult, overrideRun, runCompetition } from "@/services/scoring/runs";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";

/**
 * Agent competition (Developer Brief v3.0 §4 step 2, §7; ADR-092).
 *
 * When a listing is in the agent pool a round opens for the Admin-set window
 * (24-48 hours). Agents send a fee, a valuation and a timeline, with no visit
 * needed first. When the window ends the round is scored out of 100 and
 * stored. The Landlord then shortlists up to three agents for a free
 * valuation visit and chooses one. Rounds that were in flight when this
 * shipped are LEGACY and keep the earlier visit-first rules.
 */

export const MAX_SHORTLIST = 3;
export const SHORTLIST_FIRST_MESSAGE =
  "The landlord shortlists up to three agents for a visit once offers close. You can request a visit if you are shortlisted.";

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });
const HOUR_MS = 3_600_000;
const LIVE_MANDATES = [MandateStatus.OFFERED, MandateStatus.ACTIVE];

export type Round = {
  id: string;
  listingId: string;
  status: AgentCompetitionStatus;
  opensAt: Date;
  closesAt: Date;
  settingsVersion: number;
  scoringRunId: string | null;
  closedAt: Date | null;
  createdAt: Date;
};

const ROUND_SELECT = {
  id: true,
  listingId: true,
  status: true,
  opensAt: true,
  closesAt: true,
  settingsVersion: true,
  scoringRunId: true,
  closedAt: true,
  createdAt: true,
} as const;

async function settingsFor(version: number) {
  return (await getPlatformSettingsAt(version))?.settings ?? DEFAULT_PLATFORM_SETTINGS;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

export type ProposalForScoring = {
  id: string;
  agentId: string;
  valuationGBP: bigint;
  feeType: "PERCENT" | "FIXED";
  feeBasisPoints: number | null;
  feeGBP: bigint | null;
  timelineWeeks: number | null;
  submittedAt: Date;
};

/**
 * Proposals → scoring entries. A percentage fee is priced on the middle
 * valuation of the round, so a fee is compared on the same property value for
 * every agent and a low valuation cannot make a fee look cheaper.
 */
export function entriesFor(
  proposals: ProposalForScoring[],
  ratings: Map<string, { average: number; count: number }>,
): ScoreEntry[] {
  if (proposals.length === 0) return [];
  const base = median(proposals.map((proposal) => Number(proposal.valuationGBP)));
  return proposals.map((proposal) => {
    const rating = ratings.get(proposal.agentId);
    const fee =
      proposal.feeType === "FIXED"
        ? Number(proposal.feeGBP ?? 0)
        : Math.round((base * (proposal.feeBasisPoints ?? 0)) / 10_000);
    return {
      id: proposal.id,
      ownerId: proposal.agentId,
      values: {
        reviews: rating && rating.count > 0 ? rating.average : null,
        fee,
        valuation: Number(proposal.valuationGBP),
        timeline: proposal.timelineWeeks,
      },
      // An exact tie goes to whoever offered first.
      tieBreak: proposal.submittedAt.getTime(),
    };
  });
}

async function roundEntries(roundId: string): Promise<ScoreEntry[]> {
  const proposals = await db.agentProposal.findMany({
    where: { competitionId: roundId, status: AgentProposalStatus.SUBMITTED },
    select: {
      id: true,
      agentId: true,
      valuationGBP: true,
      feeType: true,
      feeBasisPoints: true,
      feeGBP: true,
      timelineWeeks: true,
      submittedAt: true,
    },
  });
  const ratings = await ratingSummaries(proposals.map((proposal) => proposal.agentId));
  // Brief §7: an upheld complaint ranks the agent behind clean ones (ADR-104).
  return applyPenalties(entriesFor(proposals, ratings));
}

const openOffers = (roundId: string) =>
  db.agentProposal.count({
    where: { competitionId: roundId, status: AgentProposalStatus.SUBMITTED },
  });

/**
 * The listing's live round, brought up to date: opened if the listing is in
 * the pool without one, extended if the window ended with no offers, scored
 * and closed if it ended with some, and replaced once its mandate was
 * accepted or every offer in it has gone. Null when the listing is not open
 * to agents. Safe to call from any request; every transition is a guarded
 * update, so concurrent calls agree.
 */
export async function currentRound(
  listingId: string,
  now: Date = new Date(),
): Promise<Round | null> {
  const listing = await db.landlordListing.findUnique({
    where: { id: listingId },
    select: {
      status: true,
      mandates: { where: { status: { in: LIVE_MANDATES } }, select: { id: true } },
    },
  });
  if (!listing) return null;
  const inPool =
    listing.status === LandlordListingStatus.APPROVED && listing.mandates.length === 0;

  let round = await db.agentCompetition.findFirst({
    where: { listingId, endedAt: null },
    select: ROUND_SELECT,
  });

  if (round) {
    const accepted = await db.mandate.findFirst({
      where: { listingId, acceptedAt: { gte: round.createdAt } },
      select: { id: true },
    });
    const exhausted =
      inPool &&
      round.status === AgentCompetitionStatus.CLOSED &&
      (await openOffers(round.id)) === 0;
    if (accepted || exhausted) {
      await db.agentCompetition.updateMany({
        where: { id: round.id, endedAt: null },
        data: { endedAt: now },
      });
      round = null;
    }
  }
  if (!inPool) return round;

  if (!round) {
    const { version, settings } = await getPlatformSettings();
    try {
      round = await db.agentCompetition.create({
        data: {
          id: randomUUID(),
          listingId,
          opensAt: now,
          closesAt: new Date(now.getTime() + settings.windows.agentHours * HOUR_MS),
          settingsVersion: version,
        },
        select: ROUND_SELECT,
      });
    } catch (error) {
      // Another request opened the round first (one live round per listing).
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== "P2002"
      ) {
        throw error;
      }
      round = await db.agentCompetition.findFirst({
        where: { listingId, endedAt: null },
        select: ROUND_SELECT,
      });
    }
    return round;
  }

  if (round.status !== AgentCompetitionStatus.OPEN || now < round.closesAt) return round;

  const entries = await roundEntries(round.id);
  if (entries.length === 0) {
    // Nobody offered: keep the round open for another full window.
    const settings = await settingsFor(round.settingsVersion);
    await db.agentCompetition.updateMany({
      where: {
        id: round.id,
        status: AgentCompetitionStatus.OPEN,
        closesAt: round.closesAt,
      },
      data: { closesAt: new Date(now.getTime() + settings.windows.agentHours * HOUR_MS) },
    });
  } else {
    const run = await runCompetition({
      competition: "AGENT",
      contextId: round.id,
      entries,
      settingsVersion: round.settingsVersion,
    });
    if (!run.ok)
      throw new Error(`Agent round ${round.id} could not be scored: ${run.error}`);
    const closed = await db.agentCompetition.updateMany({
      where: { id: round.id, status: AgentCompetitionStatus.OPEN },
      data: {
        status: AgentCompetitionStatus.CLOSED,
        closedAt: now,
        scoringRunId: run.runId,
      },
    });
    // ADR-110: only the request that closed the round sends the emails.
    if (closed.count === 1) await tellRoundScored(round.listingId, run.outcome.results);
  }
  return db.agentCompetition.findUnique({
    where: { id: round.id },
    select: ROUND_SELECT,
  });
}

/** Scheduled job: score every round whose window has ended. */
export async function closeDueCompetitions(now: Date = new Date()) {
  const due = await db.agentCompetition.findMany({
    where: { status: AgentCompetitionStatus.OPEN, endedAt: null, closesAt: { lte: now } },
    select: { listingId: true },
    take: 200,
  });
  let closed = 0;
  for (const { listingId } of due) {
    const round = await currentRound(listingId, now);
    if (round?.status === AgentCompetitionStatus.CLOSED) closed += 1;
  }
  return { due: due.length, closed };
}

// ── Guards used by the existing proposal, visit and mandate services ──────

export type ProposalGate =
  | { ok: true; mode: "legacy" }
  | { ok: true; mode: "round"; roundId: string; minFeeBasisPoints: number }
  | { ok: false; error: string; status: number };

/** May an Agent send or edit a proposal on this listing now? */
export async function proposalGate(
  listingId: string,
  now: Date = new Date(),
): Promise<ProposalGate> {
  const round = await currentRound(listingId, now);
  if (!round) return bad("This listing is no longer open to proposals", 404);
  if (round.status === AgentCompetitionStatus.LEGACY) return { ok: true, mode: "legacy" };
  if (round.status === AgentCompetitionStatus.CLOSED) {
    return bad("Offers for this property have closed; the landlord is choosing", 409);
  }
  const settings = await settingsFor(round.settingsVersion);
  return {
    ok: true,
    mode: "round",
    roundId: round.id,
    minFeeBasisPoints: settings.agentMinFeeBasisPoints,
  };
}

/** Null when the Agent may request a visit; otherwise why not. */
export async function visitGateMessage(
  agentId: string,
  listingId: string,
): Promise<string | null> {
  const round = await currentRound(listingId);
  if (!round || round.status === AgentCompetitionStatus.LEGACY) return null;
  if (round.status !== AgentCompetitionStatus.CLOSED) return SHORTLIST_FIRST_MESSAGE;
  const entry = await db.agentShortlistEntry.findFirst({
    where: { competitionId: round.id, agentId },
    select: { proposalId: true },
  });
  return entry ? null : SHORTLIST_FIRST_MESSAGE;
}

/** Null when the Landlord may choose this proposal now; otherwise why not. */
export async function chooseGateMessage(proposal: {
  id: string;
  listingId: string;
  competitionId: string | null;
}): Promise<string | null> {
  const round = await currentRound(proposal.listingId);
  if (!round || round.status === AgentCompetitionStatus.LEGACY) return null;
  // OD-28 renewal: when a mandate ends, the Landlord may renew with the agent
  // who held it straight away, without waiting for the new round.
  const lastMandate = await db.mandate.findFirst({
    where: { listingId: proposal.listingId, acceptedAt: { not: null } },
    orderBy: { acceptedAt: "desc" },
    select: { proposalId: true },
  });
  if (lastMandate?.proposalId === proposal.id) return null;
  if (round.status === AgentCompetitionStatus.OPEN) {
    return "Agents can still send offers. You can choose once offers close.";
  }
  if (proposal.competitionId !== round.id) {
    return "This proposal is from an earlier round and can't be chosen";
  }
  const shortlist = await db.agentShortlistEntry.findMany({
    where: { competitionId: round.id },
    select: { proposalId: true },
  });
  if (
    shortlist.length > 0 &&
    !shortlist.some((entry) => entry.proposalId === proposal.id)
  ) {
    return "Choose one of the agents you shortlisted";
  }
  return null;
}

// ── Landlord ─────────────────────────────────────────────────────────────

export type ProposalScore = {
  rank: number;
  total: number;
  tied: boolean;
  breakdown: FactorScore[];
};

export type OwnerCompetition = {
  phase: "legacy" | "open" | "closed";
  closesAt: Date;
  closedAt: Date | null;
  offers: number;
  /** While offers are open the scores still move as agents join. */
  provisional: boolean;
  scores: Record<string, ProposalScore>;
  shortlisted: string[];
  shortlistLeft: number;
  /** ADR-110: the proposal an Admin ranked first after a review, if any. */
  reviewedPick: string | null;
};

const toScores = (results: ScoreResult[]): Record<string, ProposalScore> =>
  Object.fromEntries(
    results.map((result) => [
      result.id,
      {
        rank: result.rank,
        total: result.total,
        tied: result.tied,
        breakdown: result.breakdown,
      },
    ]),
  );

/** The Landlord's view of the round on their own listing. */
export async function competitionForOwner(
  landlord: LandlordActor,
  listingId: string,
): Promise<OwnerCompetition | null> {
  if (landlord.role !== Role.LANDLORD) return null;
  if (!z.uuid().safeParse(listingId).success) return null;
  const owned = await db.landlordListing.findFirst({
    where: { id: listingId, ownerId: landlord.profileId },
    select: { id: true },
  });
  if (!owned) return null;
  const round = await currentRound(listingId);
  if (!round) return null;
  const base = { closesAt: round.closesAt, closedAt: round.closedAt };
  if (round.status === AgentCompetitionStatus.LEGACY) {
    return {
      ...base,
      phase: "legacy",
      offers: 0,
      provisional: false,
      scores: {},
      shortlisted: [],
      shortlistLeft: 0,
      reviewedPick: null,
    };
  }
  if (round.status === AgentCompetitionStatus.OPEN) {
    const entries = await roundEntries(round.id);
    const settings = await settingsFor(round.settingsVersion);
    const outcome = scoreCompetition("AGENT", settings.weights.AGENT, entries);
    return {
      ...base,
      phase: "open",
      offers: entries.length,
      provisional: true,
      scores: toScores(outcome.results),
      shortlisted: [],
      shortlistLeft: MAX_SHORTLIST,
      reviewedPick: null,
    };
  }
  const [run, shortlist, offers] = await Promise.all([
    round.scoringRunId
      ? db.scoringRun.findUnique({
          where: { id: round.scoringRunId },
          select: { results: true, overrideWinnerEntryId: true },
        })
      : null,
    db.agentShortlistEntry.findMany({
      where: { competitionId: round.id },
      select: { proposalId: true },
    }),
    openOffers(round.id),
  ]);
  const results = Array.isArray(run?.results)
    ? (run.results as unknown as ScoreResult[])
    : [];
  return {
    ...base,
    phase: "closed",
    offers,
    provisional: false,
    scores: toScores(results),
    shortlisted: shortlist.map((entry) => entry.proposalId),
    shortlistLeft: Math.max(0, MAX_SHORTLIST - shortlist.length),
    reviewedPick: run?.overrideWinnerEntryId ?? null,
  };
}

/** Shortlist an agent for a free valuation visit: at most three per round. */
export async function shortlistAgent(
  landlord: LandlordActor,
  proposalId: string,
): Promise<ServiceResult<{ listingId: string }>> {
  if (landlord.role !== Role.LANDLORD)
    return bad("Only the Landlord shortlists agents", 403);
  if (!z.uuid().safeParse(proposalId).success) return bad("Proposal not found", 404);
  const proposal = await db.agentProposal.findFirst({
    where: {
      id: proposalId,
      status: AgentProposalStatus.SUBMITTED,
      listing: { ownerId: landlord.profileId, status: LandlordListingStatus.APPROVED },
    },
    select: { id: true, agentId: true, listingId: true, competitionId: true },
  });
  if (!proposal) return bad("This proposal can't be shortlisted now", 409);
  const round = await currentRound(proposal.listingId);
  if (!round || round.status === AgentCompetitionStatus.LEGACY) {
    return bad("Shortlisting does not apply to this listing", 409);
  }
  if (round.status !== AgentCompetitionStatus.CLOSED) {
    return bad("You can shortlist once offers close", 409);
  }
  if (proposal.competitionId !== round.id) {
    return bad("This proposal is from an earlier round", 409);
  }
  const existing = await db.agentShortlistEntry.findMany({
    where: { competitionId: round.id },
    select: { proposalId: true },
  });
  if (existing.some((entry) => entry.proposalId === proposalId)) {
    return bad("This agent is already on your shortlist", 409);
  }
  if (existing.length >= MAX_SHORTLIST) {
    return bad(`You can shortlist up to ${MAX_SHORTLIST} agents`, 409);
  }
  try {
    await db.agentShortlistEntry.create({
      data: { competitionId: round.id, proposalId, agentId: proposal.agentId },
    });
  } catch {
    // The database guard refused it (a fourth entry or a proposal that just
    // changed, when two requests arrive together).
    return bad(`You can shortlist up to ${MAX_SHORTLIST} agents`, 409);
  }
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "AGENT_SHORTLISTED",
    entity: "AgentProposal",
    entityId: proposalId,
    meta: {
      listingId: proposal.listingId,
      competitionId: round.id,
      agentId: proposal.agentId,
    },
  });
  await tellShortlisted(proposal.agentId, proposal.listingId);
  return { ok: true, data: { listingId: proposal.listingId } };
}

// ── Agent ────────────────────────────────────────────────────────────────

export type AgentCompetitionView = {
  phase: "legacy" | "open" | "closed";
  closesAt: Date;
  /** Brief §7 "live counts": how many agents have offered. Never who or what. */
  offers: number;
  shortlisted: boolean;
  /** The Agent's own rank and breakdown, once the round is scored. */
  own: { rank: number; total: number; entries: number; breakdown: FactorScore[] } | null;
};

export async function competitionForAgent(
  agentId: string,
  listingId: string,
): Promise<AgentCompetitionView | null> {
  const round = await currentRound(listingId);
  if (!round) return null;
  if (round.status === AgentCompetitionStatus.LEGACY) {
    return {
      phase: "legacy",
      closesAt: round.closesAt,
      offers: 0,
      shortlisted: false,
      own: null,
    };
  }
  const [offers, entry, result] = await Promise.all([
    openOffers(round.id),
    db.agentShortlistEntry.findFirst({
      where: { competitionId: round.id, agentId },
      select: { proposalId: true },
    }),
    round.scoringRunId ? explainOwnResult(agentId, round.scoringRunId) : null,
  ]);
  return {
    phase: round.status === AgentCompetitionStatus.OPEN ? "open" : "closed",
    closesAt: round.closesAt,
    offers,
    shortlisted: Boolean(entry),
    own: result
      ? {
          rank: result.result.rank,
          total: result.result.total,
          entries: result.entries,
          breakdown: result.result.breakdown,
        }
      : null,
  };
}

// ── Admin (ADR-110) ──────────────────────────────────────────────────────

const REVIEW_DAYS = 30;

export type AdminRoundEntry = {
  proposalId: string;
  agentName: string;
  rank: number;
  total: number;
  tied: boolean;
  penalised: boolean;
  /** The offer still stands (not withdrawn or declined). */
  open: boolean;
  shortlisted: boolean;
};

export type AdminAgentRound = {
  id: string;
  listingId: string;
  listingTitle: string;
  city: string | null;
  landlordName: string;
  phase: "open" | "closed" | "ended";
  closesAt: Date;
  closedAt: Date | null;
  endedAt: Date | null;
  /** Offers standing in the round now. */
  offers: number;
  entries: AdminRoundEntry[];
  /** The automatic top entry and, if an Admin changed it, the review. */
  scoredWinner: string | null;
  review: { proposalId: string; reason: string; at: Date } | null;
  appeals: { open: number; total: number };
};

/**
 * Agent rounds for the Admin (Brief v3.0 §7: "open to Admin override and
 * appeal"): every live round, and those that ended in the last 30 days,
 * with the full scored table. Admins see every agent's figures.
 */
export async function agentRoundsForAdmin(
  now: Date = new Date(),
): Promise<AdminAgentRound[]> {
  const since = new Date(now.getTime() - REVIEW_DAYS * 24 * HOUR_MS);
  const rounds = await db.agentCompetition.findMany({
    where: {
      status: { not: AgentCompetitionStatus.LEGACY },
      OR: [{ endedAt: null }, { endedAt: { gte: since } }],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      ...ROUND_SELECT,
      endedAt: true,
      listing: { select: { title: true, city: true, owner: { select: { name: true } } } },
      shortlist: { select: { proposalId: true } },
    },
  });
  if (rounds.length === 0) return [];
  const runIds = rounds.flatMap((round) =>
    round.scoringRunId ? [round.scoringRunId] : [],
  );
  const [runs, standing] = await Promise.all([
    db.scoringRun.findMany({
      where: { id: { in: runIds } },
      select: {
        id: true,
        results: true,
        winnerEntryId: true,
        overrideWinnerEntryId: true,
        overrideReason: true,
        overriddenAt: true,
        appeals: { select: { status: true } },
      },
    }),
    db.agentProposal.findMany({
      where: {
        competitionId: { in: rounds.map((round) => round.id) },
        status: AgentProposalStatus.SUBMITTED,
      },
      select: { id: true, competitionId: true },
    }),
  ]);
  const runById = new Map(runs.map((run) => [run.id, run]));
  const results = (value: unknown) =>
    Array.isArray(value) ? (value as unknown as ScoreResult[]) : [];
  const entryIds = runs.flatMap((run) => results(run.results).map((entry) => entry.id));
  const proposals = await db.agentProposal.findMany({
    where: { id: { in: entryIds } },
    select: { id: true, status: true, agent: { select: { name: true } } },
  });
  const proposalById = new Map(proposals.map((proposal) => [proposal.id, proposal]));

  return rounds.map((round) => {
    const run = round.scoringRunId ? runById.get(round.scoringRunId) : undefined;
    const shortlisted = new Set(round.shortlist.map((entry) => entry.proposalId));
    const entries = results(run?.results).map((entry) => {
      const proposal = proposalById.get(entry.id);
      return {
        proposalId: entry.id,
        agentName: proposal?.agent.name ?? "Agent",
        rank: entry.rank,
        total: entry.total,
        tied: entry.tied,
        penalised: entry.penalised,
        open: proposal?.status === AgentProposalStatus.SUBMITTED,
        shortlisted: shortlisted.has(entry.id),
      };
    });
    return {
      id: round.id,
      listingId: round.listingId,
      listingTitle: round.listing.title,
      city: round.listing.city,
      landlordName: round.listing.owner.name ?? "Landlord",
      phase: round.endedAt
        ? "ended"
        : round.status === AgentCompetitionStatus.OPEN
          ? "open"
          : "closed",
      closesAt: round.closesAt,
      closedAt: round.closedAt,
      endedAt: round.endedAt,
      offers: standing.filter((proposal) => proposal.competitionId === round.id).length,
      entries,
      scoredWinner: run?.winnerEntryId ?? null,
      review:
        run?.overrideWinnerEntryId && run.overriddenAt
          ? {
              proposalId: run.overrideWinnerEntryId,
              reason: run.overrideReason ?? "",
              at: run.overriddenAt,
            }
          : null,
      appeals: {
        open: run?.appeals.filter((appeal) => appeal.status === "OPEN").length ?? 0,
        total: run?.appeals.length ?? 0,
      },
    };
  });
}

/**
 * An Admin changes which agent a scored round ranks first, with a reason
 * (ADR-091 `overrideRun`, once per round). The Landlord still chooses: the
 * review marks PropLink's pick on their score table and emails them. Only
 * while the round is live and the chosen offer still stands.
 */
export async function overrideAgentRound(
  admin: AdminActor,
  roundId: string,
  proposalId: string,
  reason: unknown,
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.PROJECT_OVERSIGHT))) {
    return bad("You need the project oversight permission", 403);
  }
  if (!z.uuid().safeParse(roundId).success || !z.uuid().safeParse(proposalId).success) {
    return bad("Round not found", 404);
  }
  const round = await db.agentCompetition.findUnique({
    where: { id: roundId },
    select: { listingId: true, status: true, scoringRunId: true, endedAt: true },
  });
  if (!round) return bad("Round not found", 404);
  if (round.status !== AgentCompetitionStatus.CLOSED || !round.scoringRunId) {
    return bad("Only a scored round can be reviewed", 409);
  }
  if (round.endedAt) {
    return bad("This round has ended; an agent's mandate was accepted", 409);
  }
  const standing = await db.agentProposal.findFirst({
    where: { id: proposalId, status: AgentProposalStatus.SUBMITTED },
    select: { id: true },
  });
  if (!standing) return bad("Choose an offer that is still open", 409);
  const result = await overrideRun(admin, round.scoringRunId, {
    winnerEntryId: proposalId,
    reason: typeof reason === "string" ? reason : "",
  });
  if (!result.ok) return result;
  await tellRoundReviewed(round.listingId);
  return { ok: true };
}
