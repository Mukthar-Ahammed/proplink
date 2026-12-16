import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import {
  AdminPermission,
  InvestorCapability,
  InvestorProjectStatus,
  KycStatus,
  LeadCompetitionStatus,
  LeadProofStatus,
  LeadProposalStatus,
  Role,
  SubscriptionAudience,
} from "@/generated/prisma/enums";
import { isLeadCompetitionEnabled, NOT_YET_AVAILABLE } from "@/env";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { allowsPaidFeatures, subscriptionState } from "@/services/billing/subscriptions";
import { sendProjectEmail, type ProjectNotice } from "@/services/email/mailer";
import {
  bad,
  databaseRule,
  notifyProfile,
  PROJECT_PATH,
  type Actor,
  type ServiceResult,
} from "@/services/projects/common";
import { applyPenalties } from "@/services/reputation/complaints";
import { ratingSummaries } from "@/services/reviews/reviews";
import {
  COMPETITIONS,
  type CompetitionKind,
  type FactorScore,
  type ScoreEntry,
  type ScoreResult,
} from "@/services/scoring/engine";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
} from "@/services/scoring/platformSettings";
import {
  effectiveWinner,
  explainOwnResult,
  listOpenAppeals,
  overrideRun,
  runCompetition,
} from "@/services/scoring/runs";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";
import { createDownloadLink } from "@/services/uploads/pipeline";

/**
 * Lead Investor competition (Developer Brief v3.0 §4 steps 6-7, §7, §8;
 * ADR-097). Replaces Agent nomination (OD-13) for new projects.
 *
 * A published project opens a round for the Admin-set window. Only Lead
 * Investors with approved KYC and an active Lead subscription see the project
 * and may send one sealed proposal: plan, budget, timeline, the profit split
 * offered to Co-Investors and proof of funds. The property price is fixed.
 * Nobody (other Leads, the Agent, the Landlord) sees a proposal before the
 * window closes; the database refuses late changes.
 *
 * When the window closes the round waits until an Admin has checked every
 * proof of funds, then scores the proposals with checked funds (rejected
 * ones are excluded) and offers the lead to the top one. The winner has the
 * Admin-set time (24 hours) to confirm; otherwise the next one is offered.
 * An Admin may override the winner with a reason; every member sees their
 * own breakdown and may appeal. Projects whose Agent nomination was already
 * in progress finish under the old rule.
 */

const HOUR_MS = 3_600_000;
const FINISHED_LEAD = [
  InvestorProjectStatus.COMPLETED,
  InvestorProjectStatus.LISTED_FOR_SALE,
  InvestorProjectStatus.SOLD,
];

type Round = Prisma.LeadCompetitionGetPayload<object>;

async function settingsFor(version: number) {
  return (await getPlatformSettingsAt(version))?.settings ?? DEFAULT_PLATFORM_SETTINGS;
}

const limits = (profileId: string): LimitSpec[] => [
  { kind: "user", identifier: profileId, windowSeconds: 60, limit: 10 },
  { kind: "user", identifier: profileId, windowSeconds: 3600, limit: 60 },
];

async function tell(
  profileId: string,
  notice: ProjectNotice,
  projectTitle: string,
  path: string,
) {
  await notifyProfile(profileId, "project.update", (to) =>
    sendProjectEmail({ to, notice, projectTitle, path }),
  );
}

// ── Eligibility and visibility ──────────────────────────────────────────

/**
 * Brief §4 step 6: who may see a project at the Lead stage and propose:
 * an active Investor with approved KYC and an active (or in-grace) Lead
 * Investor subscription.
 */
export async function leadCompetitionEligibility(
  profileId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const profile = await db.profile.findUnique({
    where: { id: profileId },
    select: { role: true, active: true, kycStatus: true },
  });
  if (!profile || profile.role !== Role.INVESTOR || !profile.active) {
    return { ok: false, reason: "Only active investors can lead projects" };
  }
  if (profile.kycStatus !== KycStatus.APPROVED) {
    return { ok: false, reason: "Complete identity verification (KYC) first" };
  }
  const state = await subscriptionState({ profileId, role: profile.role }, [
    SubscriptionAudience.LEAD_INVESTOR,
  ]);
  if (!allowsPaidFeatures(state)) {
    return { ok: false, reason: "An active Lead Investor subscription is needed" };
  }
  return { ok: true };
}

/**
 * True when the project is at the Lead stage under the competition rule:
 * published, no Lead yet, and no Agent nomination in progress (those finish
 * under the old rule, OD-13).
 */
export async function isLeadStage(projectId: string): Promise<boolean> {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: {
      status: true,
      leadInvestorId: true,
      nominations: { select: { id: true }, take: 1 },
    },
  });
  return (
    !!project &&
    project.status === InvestorProjectStatus.PUBLISHED &&
    project.leadInvestorId === null &&
    project.nominations.length === 0
  );
}

/** Prisma filter: projects an Investor may not see (Lead stage, not eligible). */
export function leadStageWhere(): Prisma.InvestorProjectWhereInput {
  return {
    status: InvestorProjectStatus.PUBLISHED,
    leadInvestorId: null,
    nominations: { none: {} },
  };
}

// ── The round: opening, closing, scoring, offering ──────────────────────

async function liveRound(projectId: string): Promise<Round | null> {
  return db.leadCompetition.findFirst({ where: { projectId, endedAt: null } });
}

async function endRound(round: Round, now: Date, status: LeadCompetitionStatus) {
  await db.leadCompetition.updateMany({
    where: { id: round.id, endedAt: null, status: round.status },
    data: {
      status,
      endedAt: now,
      offeredProposalId: null,
      offerExpiresAt: null,
      closedAt: round.closedAt ?? now,
    },
  });
}

/**
 * The project's live round, brought up to date (like the Agent round,
 * ADR-092): opened when the project is at the Lead stage without one;
 * extended when the window ends with no proposals; moved on to funds
 * checking, scoring and offering when it ends with some; the offer passed
 * down when it lapses. Every step is a guarded update, so concurrent calls
 * agree. Null when the project is not under the competition rule.
 */
export async function currentLeadRound(
  projectId: string,
  now: Date = new Date(),
): Promise<Round | null> {
  if (!z.uuid().safeParse(projectId).success) return null;
  let round = await liveRound(projectId);
  const leadStage = await isLeadStage(projectId);

  if (!round) {
    if (!leadStage) return null;
    const { version, settings } = await getPlatformSettings();
    try {
      round = await db.leadCompetition.create({
        data: {
          id: randomUUID(),
          projectId,
          opensAt: now,
          closesAt: new Date(now.getTime() + settings.windows.leadHours * HOUR_MS),
          settingsVersion: version,
        },
      });
    } catch (error) {
      if (!databaseRule(error)) throw error;
      round = await liveRound(projectId);
    }
    return round;
  }

  // The project left the Lead stage some other way (closed, or a legacy Lead).
  if (!leadStage && round.status !== LeadCompetitionStatus.DECIDED) {
    await endRound(round, now, LeadCompetitionStatus.FAILED);
    return null;
  }

  // Apply every transition that is due (at most a handful), then report.
  const signature = (r: Round) =>
    [r.status, r.offeredProposalId, r.closesAt.getTime(), r.endedAt?.getTime()].join("|");
  for (let step = 0; step < 10; step += 1) {
    const next = await advance(round, now);
    if (!next) return null;
    if (next.endedAt) return next.status === LeadCompetitionStatus.DECIDED ? next : null;
    if (signature(next) === signature(round)) return next;
    round = next;
  }
  return round;
}

/** One transition; returns the round after it (unchanged if none was due). */
async function advance(round: Round, now: Date): Promise<Round | null> {
  if (round.status === LeadCompetitionStatus.OPEN) {
    if (now < round.closesAt) return round;
    const submitted = await db.leadProposal.count({
      where: { competitionId: round.id, status: LeadProposalStatus.SUBMITTED },
    });
    if (submitted === 0) {
      const settings = await settingsFor(round.settingsVersion);
      await db.leadCompetition.updateMany({
        where: {
          id: round.id,
          status: LeadCompetitionStatus.OPEN,
          closesAt: round.closesAt,
        },
        data: {
          closesAt: new Date(now.getTime() + settings.windows.leadHours * HOUR_MS),
        },
      });
      return db.leadCompetition.findUnique({ where: { id: round.id } });
    }
    await db.leadCompetition.updateMany({
      where: { id: round.id, status: LeadCompetitionStatus.OPEN },
      data: { status: LeadCompetitionStatus.CHECKING_FUNDS, closedAt: now },
    });
    return db.leadCompetition.findUnique({ where: { id: round.id } });
  }

  if (round.status === LeadCompetitionStatus.CHECKING_FUNDS) {
    const pending = await db.leadProposal.count({
      where: {
        competitionId: round.id,
        status: LeadProposalStatus.SUBMITTED,
        proofStatus: LeadProofStatus.PENDING,
      },
    });
    // Fair to every Lead: nobody is passed over because their proof is unchecked.
    if (pending > 0) return round;
    await scoreAndOffer(round, now);
    return db.leadCompetition.findUnique({ where: { id: round.id } });
  }

  if (round.status === LeadCompetitionStatus.OFFERING) {
    if (!round.offerExpiresAt || now < round.offerExpiresAt) return round;
    const lapsed = await db.leadProposal.updateMany({
      where: { id: round.offeredProposalId ?? "", status: LeadProposalStatus.OFFERED },
      data: {
        status: LeadProposalStatus.LAPSED,
        decidedAt: now,
        statusReason: "Not confirmed in time",
      },
    });
    if (lapsed.count === 1) {
      logEvent("LEAD_OFFER_LAPSED", round.offeredProposalId ?? "", {
        competitionId: round.id,
        projectId: round.projectId,
      });
    }
    await offerNext(round.id, now);
    return db.leadCompetition.findUnique({ where: { id: round.id } });
  }
  return round;
}

async function completedAsLead(profileIds: string[]) {
  const rows = await db.investorProject.groupBy({
    by: ["leadInvestorId"],
    where: { leadInvestorId: { in: profileIds }, status: { in: FINISHED_LEAD } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.leadInvestorId ?? "", row._count._all]));
}

export type LeadProposalForScoring = {
  id: string;
  investorId: string;
  coInvestorShareBasisPoints: number;
  timelineWeeks: number;
  submittedAt: Date;
};

/**
 * Proposals → scoring entries (pure). Funds and record: 60 for a checked
 * proof of funds (every scored proposal has one) plus 10 per project led to
 * completion on PropLink, up to 100.
 */
export function leadEntriesFor(
  proposals: LeadProposalForScoring[],
  ratings: Map<string, { average: number; count: number }>,
  completed: Map<string, number>,
): ScoreEntry[] {
  return proposals.map((proposal) => {
    const rating = ratings.get(proposal.investorId);
    return {
      id: proposal.id,
      ownerId: proposal.investorId,
      values: {
        return: proposal.coInvestorShareBasisPoints,
        timeline: proposal.timelineWeeks,
        fundsAndRecord: Math.min(
          100,
          60 + 10 * (completed.get(proposal.investorId) ?? 0),
        ),
        reviews: rating && rating.count > 0 ? rating.average : null,
      },
      // An exact tie goes to whoever proposed first.
      tieBreak: proposal.submittedAt.getTime(),
    };
  });
}

async function scoreAndOffer(round: Round, now: Date) {
  // Rejected proof of funds cannot win (Brief §8).
  await db.leadProposal.updateMany({
    where: {
      competitionId: round.id,
      status: LeadProposalStatus.SUBMITTED,
      proofStatus: LeadProofStatus.REJECTED,
    },
    data: {
      status: LeadProposalStatus.EXCLUDED,
      decidedAt: now,
      statusReason: "Proof of funds not accepted",
    },
  });
  const proposals = await db.leadProposal.findMany({
    where: {
      competitionId: round.id,
      status: LeadProposalStatus.SUBMITTED,
      proofStatus: LeadProofStatus.APPROVED,
    },
    select: {
      id: true,
      investorId: true,
      coInvestorShareBasisPoints: true,
      timelineWeeks: true,
      submittedAt: true,
    },
  });
  if (proposals.length === 0) {
    await endRound(round, now, LeadCompetitionStatus.FAILED);
    logEvent("LEAD_COMPETITION_FAILED", round.projectId, {
      competitionId: round.id,
      reason: "No proposal with checked funds",
    });
    return;
  }
  const ids = proposals.map((proposal) => proposal.investorId);
  const [ratings, completed] = await Promise.all([
    ratingSummaries(ids),
    completedAsLead(ids),
  ]);
  const run = await runCompetition({
    competition: "LEAD_INVESTOR",
    contextId: round.id,
    // Brief §7: an upheld complaint ranks the Lead behind clean ones (ADR-104).
    entries: await applyPenalties(leadEntriesFor(proposals, ratings, completed), now),
    settingsVersion: round.settingsVersion,
  });
  if (!run.ok)
    throw new Error(`Lead round ${round.id} could not be scored: ${run.error}`);
  await offerNext(round.id, now, run.runId);
}

/** Offer order: the effective winner (override first), then by rank. */
function offerOrder(run: {
  results: unknown;
  winnerEntryId: string | null;
  overrideWinnerEntryId: string | null;
}): string[] {
  const results = (Array.isArray(run.results) ? (run.results as ScoreResult[]) : [])
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .map((result) => result.id);
  const first = effectiveWinner(run);
  return first ? [first, ...results.filter((id) => id !== first)] : results;
}

/**
 * Offers the lead to the best proposal still standing whose author can
 * still lead; authors who no longer can are excluded with a reason. Ends
 * the round when nobody is left. `runId` is set when the round has just
 * been scored.
 */
async function offerNext(roundId: string, now: Date, runId?: string) {
  const round = await db.leadCompetition.findUnique({ where: { id: roundId } });
  if (!round || round.endedAt) return;
  const scoringRunId = runId ?? round.scoringRunId;
  if (!scoringRunId) return;
  const run = await db.scoringRun.findUnique({
    where: { id: scoringRunId },
    select: { results: true, winnerEntryId: true, overrideWinnerEntryId: true },
  });
  if (!run) return;
  const standing = await db.leadProposal.findMany({
    where: { competitionId: roundId, status: LeadProposalStatus.SUBMITTED },
    select: { id: true, investorId: true },
  });
  const byId = new Map(standing.map((proposal) => [proposal.id, proposal]));
  const settings = await settingsFor(round.settingsVersion);
  const project = await db.investorProject.findUnique({
    where: { id: round.projectId },
    select: { title: true },
  });

  for (const id of offerOrder(run)) {
    const proposal = byId.get(id);
    if (!proposal) continue;
    const eligible = await leadCompetitionEligibility(proposal.investorId);
    if (!eligible.ok) {
      await db.leadProposal.updateMany({
        where: { id, status: LeadProposalStatus.SUBMITTED },
        data: {
          status: LeadProposalStatus.EXCLUDED,
          decidedAt: now,
          statusReason: `No longer eligible: ${eligible.reason}`.slice(0, 500),
        },
      });
      continue;
    }
    // The confirmation window never starts before the round closed.
    const from = Math.max(now.getTime(), round.closedAt?.getTime() ?? 0);
    const expires = new Date(from + settings.windows.winnerConfirmHours * HOUR_MS);
    const offered = await db
      .$transaction(async (tx) => {
        const moved = await tx.leadProposal.updateMany({
          where: { id, status: LeadProposalStatus.SUBMITTED },
          data: { status: LeadProposalStatus.OFFERED },
        });
        if (moved.count !== 1) return false;
        const updated = await tx.leadCompetition.updateMany({
          where: {
            id: roundId,
            endedAt: null,
            status: round.status,
            offeredProposalId: round.offeredProposalId,
            // A concurrent scorer (the job and a visitor) may have set its own run.
            scoringRunId: round.scoringRunId,
          },
          data: {
            status: LeadCompetitionStatus.OFFERING,
            scoringRunId,
            offeredProposalId: id,
            offerExpiresAt: expires,
            closedAt: round.closedAt ?? now,
          },
        });
        if (updated.count !== 1) throw new Conflict();
        return true;
      })
      .catch((error) => {
        if (error instanceof Conflict) return false;
        throw error;
      });
    if (!offered) return;
    logEvent("LEAD_OFFERED", id, {
      competitionId: roundId,
      projectId: round.projectId,
      expiresAt: expires,
    });
    if (project) {
      await tell(
        proposal.investorId,
        "lead_offer",
        project.title,
        PROJECT_PATH.investor(round.projectId),
      );
    }
    return;
  }

  // Nobody left: the round ends and a new one opens on the next visit.
  const ended = await db.leadCompetition.updateMany({
    where: { id: roundId, endedAt: null, scoringRunId: round.scoringRunId },
    data: {
      status: LeadCompetitionStatus.FAILED,
      scoringRunId: round.scoringRunId ?? scoringRunId,
      endedAt: now,
      offeredProposalId: null,
      offerExpiresAt: null,
      closedAt: round.closedAt ?? now,
    },
  });
  if (ended.count === 1) {
    logEvent("LEAD_COMPETITION_FAILED", round.projectId, {
      competitionId: roundId,
      reason: "No eligible proposal left",
    });
  }
}

class Conflict extends Error {}

/**
 * Automatic steps have no acting user, so they are not in the audit log
 * (which needs one); the proposal's status, reason and time and the stored
 * scoring run are their record. This adds a structured server log line.
 */
function logEvent(action: string, entityId: string, meta: Record<string, unknown>) {
  console.info(JSON.stringify({ event: "lead_competition", action, entityId, ...meta }));
}

/** Scheduled job: move on every round with something due. */
export async function advanceLeadCompetitions(
  now: Date = new Date(),
  /** Limit to these projects (a manual run for one project; tests). */
  scope?: { projectIds: string[] },
) {
  const due = await db.leadCompetition.findMany({
    where: {
      endedAt: null,
      ...(scope ? { projectId: { in: scope.projectIds } } : {}),
      OR: [
        { status: LeadCompetitionStatus.OPEN, closesAt: { lte: now } },
        { status: LeadCompetitionStatus.CHECKING_FUNDS },
        { status: LeadCompetitionStatus.OFFERING, offerExpiresAt: { lte: now } },
      ],
    },
    select: { projectId: true, status: true },
    take: 200,
  });
  let moved = 0;
  for (const { projectId, status } of due) {
    const after = await currentLeadRound(projectId, now);
    if (!after || after.status !== status) moved += 1;
  }
  return { due: due.length, moved };
}

// ── The Lead: proposing, confirming, declining ──────────────────────────

const pounds = z
  .string()
  .trim()
  .regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount in pounds")
  .transform((value) => BigInt(Math.round(Number(value) * 100)));

export const leadProposalSchema = z
  .object({
    plan: z
      .string()
      .trim()
      .min(20, "Describe your plan in at least 20 characters")
      .max(5000, "Keep the plan under 5,000 characters"),
    budget: pounds,
    timelineWeeks: z.coerce
      .number()
      .int("Whole weeks")
      .min(1, "At least one week")
      .max(260, "At most 260 weeks"),
    coInvestorSharePercent: z.coerce
      .number()
      .min(0, "Between 0 and 100")
      .max(100, "Between 0 and 100")
      .transform((value) => Math.round(value * 100)),
    proofFileId: z.uuid("Upload your proof of funds"),
  })
  .strict();

/** Sends or changes the Lead's sealed proposal while the round is open. */
export async function submitLeadProposal(
  investor: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ proposalId: string }>> {
  if (investor.role !== Role.INVESTOR) return bad("Only investors propose to lead", 403);
  // ADR-109: off in production until the automated-decision sign-off.
  if (!isLeadCompetitionEnabled()) return bad(NOT_YET_AVAILABLE, 403);
  const parsed = leadProposalSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check your proposal");
  const eligible = await leadCompetitionEligibility(investor.profileId);
  if (!eligible.ok) return bad(eligible.reason, 403);
  if (!(await consumeRateLimits("lead_proposal", limits(investor.profileId)))) {
    return bad("Too many changes; wait a minute", 429);
  }
  const round = await currentLeadRound(projectId, now);
  if (!round) return bad("This project is not open for Lead proposals", 404);
  if (round.status !== LeadCompetitionStatus.OPEN || now >= round.closesAt) {
    return bad("Proposals for this project have closed", 409);
  }
  const file = await db.uploadedFile.findFirst({
    where: {
      id: parsed.data.proofFileId,
      ownerId: investor.profileId,
      purpose: "document",
      status: "AVAILABLE",
    },
    select: { id: true },
  });
  if (!file)
    return bad("Upload your proof of funds again; that file is not available", 409);

  const content = {
    plan: parsed.data.plan,
    budgetGBP: parsed.data.budget,
    timelineWeeks: parsed.data.timelineWeeks,
    coInvestorShareBasisPoints: parsed.data.coInvestorSharePercent,
  };
  const existing = await db.leadProposal.findUnique({
    where: {
      competitionId_investorId: {
        competitionId: round.id,
        investorId: investor.profileId,
      },
    },
    select: { id: true, status: true, proofFileId: true },
  });
  let proposalId: string;
  try {
    if (existing) {
      if (existing.status !== LeadProposalStatus.SUBMITTED) {
        return bad("You withdrew from this round", 409);
      }
      const newProof = existing.proofFileId !== parsed.data.proofFileId;
      await db.leadProposal.update({
        where: { id: existing.id },
        data: {
          ...content,
          ...(newProof
            ? {
                proofFileId: parsed.data.proofFileId,
                proofStatus: LeadProofStatus.PENDING,
                proofDecidedBy: null,
                proofDecidedAt: null,
                proofReason: null,
              }
            : {}),
        },
      });
      proposalId = existing.id;
    } else {
      proposalId = randomUUID();
      await db.leadProposal.create({
        data: {
          id: proposalId,
          competitionId: round.id,
          projectId,
          investorId: investor.profileId,
          proofFileId: parsed.data.proofFileId,
          ...content,
        },
      });
    }
  } catch (error) {
    const rule = databaseRule(error);
    if (rule)
      return bad("Proposals for this project have closed, or the file was refused", 409);
    throw error;
  }
  await writeAudit({
    actorUserId: investor.legacyUserId,
    action: existing ? "LEAD_PROPOSAL_CHANGED" : "LEAD_PROPOSAL_SUBMITTED",
    entity: "LeadProposal",
    entityId: proposalId,
    meta: { projectId, competitionId: round.id },
  });
  return { ok: true, data: { proposalId } };
}

export async function withdrawLeadProposal(
  investor: Actor,
  projectId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (investor.role !== Role.INVESTOR) return bad("Only investors propose to lead", 403);
  const round = await currentLeadRound(projectId, now);
  if (!round || round.status !== LeadCompetitionStatus.OPEN || now >= round.closesAt) {
    return bad("Proposals for this project have closed", 409);
  }
  const moved = await db.leadProposal
    .updateMany({
      where: {
        competitionId: round.id,
        investorId: investor.profileId,
        status: LeadProposalStatus.SUBMITTED,
      },
      data: {
        status: LeadProposalStatus.WITHDRAWN,
        decidedAt: now,
        statusReason: "Withdrawn",
      },
    })
    .catch((error) => {
      if (databaseRule(error)) return { count: 0 };
      throw error;
    });
  if (moved.count !== 1) return bad("You have no proposal to withdraw", 404);
  await writeAudit({
    actorUserId: investor.legacyUserId,
    action: "LEAD_PROPOSAL_WITHDRAWN",
    entity: "InvestorProject",
    entityId: projectId,
    meta: { competitionId: round.id },
  });
  return { ok: true };
}

/** The offered Lead confirms: the project gets its Lead and opens for pledges. */
export async function confirmLead(
  investor: Actor,
  projectId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (investor.role !== Role.INVESTOR) return bad("Only the chosen Lead confirms", 403);
  const round = await currentLeadRound(projectId, now);
  if (
    !round ||
    round.status !== LeadCompetitionStatus.OFFERING ||
    !round.offeredProposalId
  ) {
    return bad("There is no offer to confirm", 409);
  }
  const proposal = await db.leadProposal.findFirst({
    where: {
      id: round.offeredProposalId,
      investorId: investor.profileId,
      status: LeadProposalStatus.OFFERED,
    },
    select: { id: true },
  });
  if (!proposal) return bad("There is no offer to confirm", 409);
  const eligible = await leadCompetitionEligibility(investor.profileId);
  if (!eligible.ok) return bad(eligible.reason, 403);

  try {
    await db.$transaction(async (tx) => {
      const moved = await tx.leadProposal.updateMany({
        where: { id: proposal.id, status: LeadProposalStatus.OFFERED },
        data: { status: LeadProposalStatus.CONFIRMED, decidedAt: now },
      });
      if (moved.count !== 1) throw new Conflict("proposal");
      const decided = await tx.leadCompetition.updateMany({
        where: {
          id: round.id,
          status: LeadCompetitionStatus.OFFERING,
          offeredProposalId: proposal.id,
          offerExpiresAt: { gt: now },
        },
        data: {
          status: LeadCompetitionStatus.DECIDED,
          decidedAt: now,
          endedAt: now,
          offeredProposalId: null,
          offerExpiresAt: null,
        },
      });
      if (decided.count !== 1) throw new Conflict("round");
      const opened = await tx.investorProject.updateMany({
        where: {
          id: projectId,
          status: InvestorProjectStatus.PUBLISHED,
          leadInvestorId: null,
        },
        data: {
          leadInvestorId: investor.profileId,
          leadConfirmedAt: now,
          status: InvestorProjectStatus.OPEN_FOR_INVESTMENT,
        },
      });
      if (opened.count !== 1) throw new Conflict("project");
      await tx.investorCapabilityGrant.upsert({
        where: {
          profileId_capability: {
            profileId: investor.profileId,
            capability: InvestorCapability.LEAD_INVESTOR,
          },
        },
        create: {
          profileId: investor.profileId,
          capability: InvestorCapability.LEAD_INVESTOR,
          grantedBy: investor.profileId,
        },
        update: {},
      });
    });
  } catch (error) {
    const rule = databaseRule(error);
    if (error instanceof Conflict || rule) {
      // Says which guard refused, so a rare refusal can be explained later.
      logEvent("LEAD_CONFIRM_REFUSED", proposal.id, {
        projectId,
        step: error instanceof Conflict ? error.message : "database",
        code: rule?.code,
        detail: rule?.message.slice(0, 300),
      });
      return bad("This offer has expired or was already decided", 409);
    }
    throw error;
  }

  await writeAudit({
    actorUserId: investor.legacyUserId,
    action: "PROJECT_LEAD_CONFIRMED",
    entity: "InvestorProject",
    entityId: projectId,
    meta: { competitionId: round.id, proposalId: proposal.id },
  });
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { title: true, agentId: true },
  });
  if (project) {
    await tell(
      project.agentId,
      "lead_confirmed_agent",
      project.title,
      PROJECT_PATH.agent(projectId),
    );
    const others = await db.leadProposal.findMany({
      where: { competitionId: round.id, investorId: { not: investor.profileId } },
      select: { investorId: true },
    });
    for (const other of others) {
      await tell(
        other.investorId,
        "lead_not_chosen",
        project.title,
        PROJECT_PATH.investor(projectId),
      );
    }
  }
  // ADR-099: the Solicitor round opens as soon as the Lead is confirmed
  // (best effort; the hourly job opens it otherwise).
  await import("@/services/projects/solicitorCompetition")
    .then(({ currentSolicitorRound }) => currentSolicitorRound(projectId))
    .catch((error) => console.error("solicitor round did not open", projectId, error));
  return { ok: true };
}

/** The offered Lead declines; the next proposal is offered at once. */
export async function declineLead(
  investor: Actor,
  projectId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (investor.role !== Role.INVESTOR) return bad("Only the chosen Lead declines", 403);
  const round = await currentLeadRound(projectId, now);
  if (
    !round ||
    round.status !== LeadCompetitionStatus.OFFERING ||
    !round.offeredProposalId
  ) {
    return bad("There is no offer to decline", 409);
  }
  const moved = await db.leadProposal.updateMany({
    where: {
      id: round.offeredProposalId,
      investorId: investor.profileId,
      status: LeadProposalStatus.OFFERED,
    },
    data: {
      status: LeadProposalStatus.DECLINED,
      decidedAt: now,
      statusReason: "Declined",
    },
  });
  if (moved.count !== 1) return bad("There is no offer to decline", 409);
  await writeAudit({
    actorUserId: investor.legacyUserId,
    action: "LEAD_OFFER_DECLINED",
    entity: "LeadProposal",
    entityId: round.offeredProposalId,
    meta: { competitionId: round.id, projectId },
  });
  await offerNext(round.id, now);
  return { ok: true };
}

// ── Views ───────────────────────────────────────────────────────────────

export type LeadRoundPhase =
  "open" | "checking_funds" | "offering" | "decided" | "failed";

const PHASE: Record<LeadCompetitionStatus, LeadRoundPhase> = {
  OPEN: "open",
  CHECKING_FUNDS: "checking_funds",
  OFFERING: "offering",
  DECIDED: "decided",
  FAILED: "failed",
};

export type InvestorLeadRound = {
  roundId: string;
  phase: LeadRoundPhase;
  closesAt: Date;
  /** Brief §7 "live counts": how many proposals, never whose or what. */
  proposals: number;
  eligible: { ok: true } | { ok: false; reason: string };
  mine: null | {
    id: string;
    plan: string;
    budgetGBP: bigint;
    timelineWeeks: number;
    coInvestorShareBasisPoints: number;
    proofFileId: string;
    proofStatus: LeadProofStatus;
    proofReason: string | null;
    status: LeadProposalStatus;
    statusReason: string | null;
  };
  /** Set while the lead is offered to this investor. */
  offerExpiresAt: Date | null;
  /** Own rank and breakdown once scored (never anyone else's). */
  own: null | {
    runId: string;
    rank: number;
    total: number;
    entries: number;
    won: boolean;
    breakdown: FactorScore[];
    appealed: boolean;
  };
};

/** What an Investor sees of a project's round (null: not under the rule). */
export async function leadRoundForInvestor(
  investor: Actor,
  projectId: string,
): Promise<InvestorLeadRound | null> {
  if (investor.role !== Role.INVESTOR) return null;
  const round =
    (await currentLeadRound(projectId)) ??
    (await db.leadCompetition.findFirst({
      where: { projectId, proposals: { some: { investorId: investor.profileId } } },
      orderBy: { createdAt: "desc" },
    }));
  if (!round) return null;
  const [proposals, mine, eligible] = await Promise.all([
    db.leadProposal.count({
      where: {
        competitionId: round.id,
        status: { notIn: [LeadProposalStatus.WITHDRAWN] },
      },
    }),
    db.leadProposal.findUnique({
      where: {
        competitionId_investorId: {
          competitionId: round.id,
          investorId: investor.profileId,
        },
      },
      select: {
        id: true,
        plan: true,
        budgetGBP: true,
        timelineWeeks: true,
        coInvestorShareBasisPoints: true,
        proofFileId: true,
        proofStatus: true,
        proofReason: true,
        status: true,
        statusReason: true,
      },
    }),
    leadCompetitionEligibility(investor.profileId),
  ]);
  const result = round.scoringRunId
    ? await explainOwnResult(investor.profileId, round.scoringRunId)
    : null;
  const appealed = result
    ? (await db.scoringAppeal.count({
        where: { runId: result.runId, appellantId: investor.profileId },
      })) > 0
    : false;
  return {
    roundId: round.id,
    phase: PHASE[round.status],
    closesAt: round.closesAt,
    proposals,
    eligible,
    mine,
    offerExpiresAt:
      mine && round.offeredProposalId === mine.id ? round.offerExpiresAt : null,
    own: result
      ? {
          runId: result.runId,
          rank: result.result.rank,
          total: result.result.total,
          entries: result.entries,
          won: result.won,
          breakdown: result.result.breakdown,
          appealed,
        }
      : null,
  };
}

/** The Investor's own proposals across projects, for the dashboard. */
export async function myLeadProposals(investor: Actor) {
  if (investor.role !== Role.INVESTOR) return [];
  const rows = await db.leadProposal.findMany({
    where: { investorId: investor.profileId },
    orderBy: { submittedAt: "desc" },
    take: 50,
    select: {
      id: true,
      projectId: true,
      status: true,
      proofStatus: true,
      submittedAt: true,
      project: { select: { title: true } },
      competition: {
        select: {
          status: true,
          closesAt: true,
          scoringRunId: true,
          offeredProposalId: true,
          offerExpiresAt: true,
        },
      },
    },
  });
  return Promise.all(
    rows.map(async (row) => {
      const own = row.competition.scoringRunId
        ? await explainOwnResult(investor.profileId, row.competition.scoringRunId)
        : null;
      return {
        id: row.id,
        projectId: row.projectId,
        title: row.project.title,
        status: row.status,
        proofStatus: row.proofStatus,
        phase: PHASE[row.competition.status],
        closesAt: row.competition.closesAt,
        offerExpiresAt:
          row.competition.offeredProposalId === row.id
            ? row.competition.offerExpiresAt
            : null,
        rank: own?.result.rank ?? null,
        entries: own?.entries ?? null,
      };
    }),
  );
}

/** Lead-stage projects open for proposals, for eligible Leads only. */
export async function openLeadProjects(investor: Actor) {
  if (investor.role !== Role.INVESTOR) return [];
  if (!(await leadCompetitionEligibility(investor.profileId)).ok) return [];
  const projects = await db.investorProject.findMany({
    where: leadStageWhere(),
    select: {
      id: true,
      title: true,
      publishedAt: true,
      listing: { select: { city: true } },
    },
    orderBy: { publishedAt: "desc" },
    take: 50,
  });
  const out = [];
  for (const project of projects) {
    const round = await currentLeadRound(project.id);
    if (round?.status === LeadCompetitionStatus.OPEN) {
      out.push({ ...project, city: project.listing.city, closesAt: round.closesAt });
    }
  }
  return out;
}

export type AgentLeadRound = {
  phase: LeadRoundPhase;
  closesAt: Date;
  proposals: number;
  /** Only after the window closes, ranked; authors stay anonymous. */
  ranked: {
    label: string;
    rank: number;
    total: number;
    budgetGBP: bigint;
    timelineWeeks: number;
    coInvestorShareBasisPoints: number;
    plan: string;
    status: LeadProposalStatus;
  }[];
};

/** The project's Agent: counts while open, the ranked proposals afterwards. */
export async function leadRoundForAgent(
  agent: Actor,
  projectId: string,
): Promise<AgentLeadRound | null> {
  if (agent.role !== Role.AGENT) return null;
  const project = await db.investorProject.findFirst({
    where: { id: projectId, agentId: agent.profileId },
    select: { id: true },
  });
  if (!project) return null;
  const round =
    (await currentLeadRound(projectId)) ??
    (await db.leadCompetition.findFirst({
      where: { projectId, status: LeadCompetitionStatus.DECIDED },
      orderBy: { createdAt: "desc" },
    }));
  if (!round) return null;
  const proposals = await db.leadProposal.count({
    where: { competitionId: round.id, status: { not: LeadProposalStatus.WITHDRAWN } },
  });
  const base = { phase: PHASE[round.status], closesAt: round.closesAt, proposals };
  if (!round.scoringRunId) return { ...base, ranked: [] };
  const run = await db.scoringRun.findUnique({
    where: { id: round.scoringRunId },
    select: { results: true },
  });
  const results = Array.isArray(run?.results)
    ? (run.results as unknown as ScoreResult[])
    : [];
  const rows = await db.leadProposal.findMany({
    where: { id: { in: results.map((result) => result.id) } },
    select: {
      id: true,
      budgetGBP: true,
      timelineWeeks: true,
      coInvestorShareBasisPoints: true,
      plan: true,
      status: true,
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    ...base,
    ranked: results
      .slice()
      .sort((a, b) => a.rank - b.rank)
      .flatMap((result) => {
        const row = byId.get(result.id);
        return row
          ? [
              {
                label: `Proposal ${result.rank}`,
                rank: result.rank,
                total: result.total,
                budgetGBP: row.budgetGBP,
                timelineWeeks: row.timelineWeeks,
                coInvestorShareBasisPoints: row.coInvestorShareBasisPoints,
                plan: row.plan,
                status: row.status,
              },
            ]
          : [];
      }),
  };
}

// ── Admin ───────────────────────────────────────────────────────────────

type AdminActor = { profileId: string; legacyUserId: string };

/** Proofs of funds waiting for a check (Brief §8), oldest first. */
export async function listPendingProofs() {
  return db.leadProposal.findMany({
    where: { proofStatus: LeadProofStatus.PENDING, status: LeadProposalStatus.SUBMITTED },
    orderBy: { submittedAt: "asc" },
    take: 100,
    select: {
      id: true,
      projectId: true,
      budgetGBP: true,
      submittedAt: true,
      project: { select: { title: true, capitalRequiredGBP: true } },
      investor: { select: { name: true, legacyUser: { select: { email: true } } } },
      proofFile: { select: { originalName: true } },
      competition: { select: { status: true, closesAt: true } },
    },
  });
}

export async function countPendingProofs(): Promise<number> {
  return db.leadProposal.count({
    where: { proofStatus: LeadProofStatus.PENDING, status: LeadProposalStatus.SUBMITTED },
  });
}

/** A 5-minute link to a proof of funds; every Admin view is audited. */
export async function proofLinkForAdmin(
  admin: AdminActor,
  proposalId: string,
): Promise<ServiceResult<{ url: string }>> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.VERIFICATION))) {
    return bad("You need the verification permission", 403);
  }
  if (!z.uuid().safeParse(proposalId).success) return bad("Proposal not found", 404);
  const proposal = await db.leadProposal.findUnique({
    where: { id: proposalId },
    select: { proofFileId: true, projectId: true },
  });
  if (!proposal) return bad("Proposal not found", 404);
  const link = await createDownloadLink(
    { profileId: admin.profileId, role: Role.ADMIN },
    proposal.proofFileId,
  );
  if (!link.ok) return bad("This file is not available", 404);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "LEAD_PROOF_VIEWED",
    entity: "LeadProposal",
    entityId: proposalId,
    meta: { projectId: proposal.projectId },
  });
  return { ok: true, data: { url: link.url } };
}

const proofDecisionSchema = z
  .object({
    approve: z.boolean(),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((value) => value.approve || (value.reason?.length ?? 0) >= 3, {
    message: "Give a reason for not accepting it",
  });

/** Brief §8: an Admin accepts or rejects a proof of funds, with a reason. */
export async function decideProof(
  admin: AdminActor,
  proposalId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.VERIFICATION))) {
    return bad("You need the verification permission", 403);
  }
  const parsed = proofDecisionSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check the decision");
  if (!z.uuid().safeParse(proposalId).success) return bad("Proposal not found", 404);
  const moved = await db.leadProposal
    .updateMany({
      where: {
        id: proposalId,
        proofStatus: LeadProofStatus.PENDING,
        status: LeadProposalStatus.SUBMITTED,
      },
      data: {
        proofStatus: parsed.data.approve
          ? LeadProofStatus.APPROVED
          : LeadProofStatus.REJECTED,
        proofDecidedBy: admin.profileId,
        proofDecidedAt: now,
        proofReason: parsed.data.approve
          ? parsed.data.reason || null
          : parsed.data.reason,
      },
    })
    .catch((error) => {
      if (databaseRule(error)) return { count: 0 };
      throw error;
    });
  if (moved.count !== 1) return bad("This proof was already decided", 409);
  const proposal = await db.leadProposal.findUnique({
    where: { id: proposalId },
    select: { investorId: true, projectId: true, project: { select: { title: true } } },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: parsed.data.approve ? "LEAD_PROOF_APPROVED" : "LEAD_PROOF_REJECTED",
    entity: "LeadProposal",
    entityId: proposalId,
    meta: { projectId: proposal?.projectId, reason: parsed.data.reason ?? null },
  });
  if (proposal) {
    if (!parsed.data.approve) {
      await tell(
        proposal.investorId,
        "lead_proof_rejected",
        proposal.project.title,
        PROJECT_PATH.investor(proposal.projectId),
      );
    }
    // The last unchecked proof may let the round move on now.
    await currentLeadRound(proposal.projectId, now);
  }
  return { ok: true };
}

/** Everything about a project's rounds, for the Admin. */
export async function leadRoundsForAdmin(projectId: string) {
  if (!z.uuid().safeParse(projectId).success) return [];
  await currentLeadRound(projectId);
  const rounds = await db.leadCompetition.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    take: 10,
    include: {
      scoringRun: {
        select: {
          id: true,
          results: true,
          winnerEntryId: true,
          overrideWinnerEntryId: true,
          overrideReason: true,
        },
      },
      proposals: {
        orderBy: { submittedAt: "asc" },
        select: {
          id: true,
          investorId: true,
          plan: true,
          budgetGBP: true,
          timelineWeeks: true,
          coInvestorShareBasisPoints: true,
          proofStatus: true,
          proofReason: true,
          status: true,
          statusReason: true,
          submittedAt: true,
          investor: { select: { name: true } },
        },
      },
    },
  });
  return rounds.map((round) => {
    const results = Array.isArray(round.scoringRun?.results)
      ? (round.scoringRun.results as unknown as ScoreResult[])
      : [];
    const scores = new Map(results.map((result) => [result.id, result]));
    return {
      ...round,
      proposals: round.proposals.map((proposal) => ({
        ...proposal,
        score: scores.get(proposal.id) ?? null,
      })),
    };
  });
}

/**
 * Brief §7: an Admin replaces the automatic winner with a reason (recorded
 * on the scoring run). The current offer, if any, is withdrawn and the
 * chosen proposal is offered, with a fresh confirmation window.
 */
export async function overrideLeadWinner(
  admin: AdminActor,
  projectId: string,
  proposalId: string,
  reason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.PROJECT_OVERSIGHT))) {
    return bad("You need the project oversight permission", 403);
  }
  const round = await currentLeadRound(projectId, now);
  if (!round || round.status !== LeadCompetitionStatus.OFFERING || !round.scoringRunId) {
    return bad("The winner can be changed only while the lead is on offer", 409);
  }
  const chosen = await db.leadProposal.findFirst({
    where: {
      id: proposalId,
      competitionId: round.id,
      status: { in: [LeadProposalStatus.SUBMITTED, LeadProposalStatus.OFFERED] },
      proofStatus: LeadProofStatus.APPROVED,
    },
    select: { id: true, status: true },
  });
  if (!chosen) return bad("Choose a standing proposal with checked funds", 409);
  if (chosen.status === LeadProposalStatus.OFFERED) {
    return bad("That proposal already has the offer", 409);
  }
  const overridden = await overrideRun(admin, round.scoringRunId, {
    winnerEntryId: proposalId,
    reason: typeof reason === "string" ? reason : "",
  });
  if (!overridden.ok) return overridden;
  // Withdraw the current offer: that proposal goes back into the ranking.
  await db.leadProposal.updateMany({
    where: { id: round.offeredProposalId ?? "", status: LeadProposalStatus.OFFERED },
    data: { status: LeadProposalStatus.SUBMITTED },
  });
  await offerNext(round.id, now);
  return { ok: true };
}

/** Live rounds (newest first) with their proposals and scores, for the Admin. */
export async function liveLeadRoundsForAdmin() {
  const live = await db.leadCompetition.findMany({
    where: { endedAt: null },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { projectId: true },
  });
  const rounds = await Promise.all(
    live.map(async ({ projectId }) => {
      const [latest] = await leadRoundsForAdmin(projectId);
      const project = await db.investorProject.findUnique({
        where: { id: projectId },
        select: { title: true },
      });
      return latest && !latest.endedAt
        ? { ...latest, title: project?.title ?? "" }
        : null;
    }),
  );
  return rounds.filter((round) => round !== null);
}

/** Open scoring appeals with what they are about, for the Admin. */
export async function openAppealsForAdmin() {
  const appeals = await listOpenAppeals();
  const leadRoundIds = appeals
    .filter((appeal) => appeal.run.competition === "LEAD_INVESTOR")
    .map((appeal) => appeal.run.contextId);
  const rounds = await db.leadCompetition.findMany({
    where: { id: { in: leadRoundIds } },
    select: { id: true, projectId: true, project: { select: { title: true } } },
  });
  const byRound = new Map(rounds.map((round) => [round.id, round]));
  return appeals.map((appeal) => {
    const round = byRound.get(appeal.run.contextId);
    return {
      id: appeal.id,
      reason: appeal.reason,
      createdAt: appeal.createdAt,
      competition: appeal.run.competition,
      projectId: round?.projectId ?? null,
      about: round
        ? round.project.title
        : `${COMPETITIONS[appeal.run.competition as CompetitionKind].label} ranking`,
    };
  });
}
