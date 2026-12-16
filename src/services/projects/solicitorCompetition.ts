import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import {
  AdminPermission,
  InvestorProjectStatus,
  LeadProposalStatus,
  ProjectSolicitorStatus,
  Role,
  SolicitorApplicationStatus,
  SolicitorBidStatus,
  SolicitorCompetitionStatus,
  SolicitorFirmStatus,
  SubscriptionAudience,
} from "@/generated/prisma/enums";
import { isSolicitorCompetitionEnabled, NOT_YET_AVAILABLE } from "@/env";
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
import { inviteSolicitor } from "@/services/projects/solicitors";
import { applyPenalties } from "@/services/reputation/complaints";
import { ratingSummaries } from "@/services/reviews/reviews";
import type { FactorScore, ScoreEntry, ScoreResult } from "@/services/scoring/engine";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
} from "@/services/scoring/platformSettings";
import {
  effectiveWinner,
  explainOwnResult,
  overrideRun,
  runCompetition,
} from "@/services/scoring/runs";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";

/**
 * Solicitor competition (Developer Brief v3.0 §4 step 8, §7; Interpreted;
 * ADR-099). Replaces the Lead Investor's choice of firm (ADR-086 S3) for
 * projects whose Lead won the Lead competition (ADR-097).
 *
 * Once the Lead is confirmed, a round opens for the Admin-set window and
 * every eligible Solicitor is invited: approved member, active subscription,
 * covering the project's region, doing the project's kind of work. Each
 * confirms a fixed fee and disbursements for this project and that they have
 * no conflict; bids are sealed. At close, fee (fee + disbursements) and
 * reviews decide; an exact tie goes to the Solicitor appointed least
 * recently (never appointed first). The Lead Investor and the Agent may raise
 * a conflict about the winner; the Admin then appoints (opening the project
 * workspace through the existing instruction), excludes the winner (the next
 * one wins) or, with a reason, picks another bid. Whether appointment should
 * be fully automatic is open (Brief §15), so an Admin confirms it.
 */

const HOUR_MS = 3_600_000;
const SOLICITOR_STAGE: InvestorProjectStatus[] = [
  InvestorProjectStatus.OPEN_FOR_INVESTMENT,
  InvestorProjectStatus.FUNDED,
  InvestorProjectStatus.IN_WORKS,
];
const LIVE_APPOINTMENT = [ProjectSolicitorStatus.INVITED, ProjectSolicitorStatus.ACTIVE];

/** The kind of work a project needs from its Solicitor (Proposed, ADR-099). */
export const WORK_TYPE_FOR_MODE: Record<string, string> = {
  REFURBISHMENT: "Residential conveyancing",
  DEVELOPMENT_JV: "Joint venture agreements",
};

type Round = Prisma.SolicitorCompetitionGetPayload<object>;
class Conflict extends Error {}

const limits = (profileId: string): LimitSpec[] => [
  { kind: "user", identifier: profileId, windowSeconds: 60, limit: 10 },
  { kind: "user", identifier: profileId, windowSeconds: 3600, limit: 60 },
];

function logEvent(action: string, entityId: string, meta: Record<string, unknown>) {
  console.info(
    JSON.stringify({ event: "solicitor_competition", action, entityId, ...meta }),
  );
}

async function tell(
  profileId: string,
  notice: ProjectNotice,
  title: string,
  path: string,
) {
  await notifyProfile(profileId, "project.update", (to) =>
    sendProjectEmail({ to, notice, projectTitle: title, path }),
  );
}

const normalRegion = (value: string) =>
  value.toLowerCase().replace(/\s+/g, " ").replace(/&/g, "and").trim();

// ── Eligibility and stage ───────────────────────────────────────────────

type ProjectFacts = { region: string | null; mode: string };

async function projectFacts(projectId: string): Promise<ProjectFacts | null> {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { mode: true, listing: { select: { region: true } } },
  });
  return project ? { region: project.listing.region ?? null, mode: project.mode } : null;
}

/**
 * Brief §4 step 8, §7: who is invited. An unknown project region invites
 * every region rather than nobody.
 */
export async function solicitorEligibility(
  profileId: string,
  facts: ProjectFacts,
): Promise<{ ok: true; firmId: string } | { ok: false; reason: string }> {
  const profile = await db.profile.findUnique({
    where: { id: profileId },
    select: {
      role: true,
      active: true,
      solicitorApplication: {
        select: {
          status: true,
          regions: true,
          workTypes: true,
          firmId: true,
          firm: { select: { status: true } },
        },
      },
    },
  });
  const application = profile?.solicitorApplication;
  if (!profile || profile.role !== Role.SOLICITOR || !profile.active) {
    return { ok: false, reason: "Only active Solicitors bid" };
  }
  if (
    !application ||
    application.status !== SolicitorApplicationStatus.APPROVED ||
    !application.firmId ||
    application.firm?.status !== SolicitorFirmStatus.APPROVED
  ) {
    return { ok: false, reason: "Your membership must be approved first" };
  }
  const state = await subscriptionState({ profileId, role: profile.role }, [
    SubscriptionAudience.SOLICITOR,
  ]);
  if (!allowsPaidFeatures(state)) {
    return { ok: false, reason: "An active Solicitor subscription is needed" };
  }
  if (
    facts.region &&
    !application.regions.some(
      (region) => normalRegion(region) === normalRegion(facts.region!),
    )
  ) {
    return { ok: false, reason: "The project is outside the regions you cover" };
  }
  const needed = WORK_TYPE_FOR_MODE[facts.mode];
  if (needed && !application.workTypes.includes(needed)) {
    return { ok: false, reason: `The project needs ${needed.toLowerCase()} work` };
  }
  return { ok: true, firmId: application.firmId };
}

/**
 * True when the project's Solicitor is chosen by competition: its Lead won
 * the Lead competition, it is live, and no Solicitor process has started
 * another way (an appointment, the Lead's choice of firm or a firm asked to
 * name its Solicitor).
 */
export async function isSolicitorStage(projectId: string): Promise<boolean> {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: {
      status: true,
      leadInvestorId: true,
      leadProposals: {
        where: { status: LeadProposalStatus.CONFIRMED },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (
    !project ||
    !project.leadInvestorId ||
    project.leadProposals.length === 0 ||
    !SOLICITOR_STAGE.includes(project.status)
  ) {
    return false;
  }
  const [appointed, choices, nominations] = await Promise.all([
    db.projectSolicitor.count({ where: { projectId, status: { in: LIVE_APPOINTMENT } } }),
    db.solicitorSelection.count({ where: { projectId } }),
    db.solicitorNomination.count({ where: { projectId, status: "PENDING" } }),
  ]);
  return appointed === 0 && choices === 0 && nominations === 0;
}

// ── The round ───────────────────────────────────────────────────────────

async function liveRound(projectId: string) {
  return db.solicitorCompetition.findFirst({ where: { projectId, endedAt: null } });
}

async function settingsFor(version: number) {
  return (await getPlatformSettingsAt(version))?.settings ?? DEFAULT_PLATFORM_SETTINGS;
}

/** Tells every eligible Solicitor about a new round (best effort). */
async function inviteEligible(round: Round) {
  const [facts, project, candidates] = await Promise.all([
    projectFacts(round.projectId),
    db.investorProject.findUnique({
      where: { id: round.projectId },
      select: { title: true },
    }),
    db.solicitorApplication.findMany({
      where: { status: SolicitorApplicationStatus.APPROVED },
      select: { profileId: true },
      take: 500,
    }),
  ]);
  if (!facts || !project) return 0;
  let invited = 0;
  for (const { profileId } of candidates) {
    if (!(await solicitorEligibility(profileId, facts)).ok) continue;
    invited += 1;
    await tell(
      profileId,
      "solicitor_bid_invite",
      project.title,
      PROJECT_PATH.solicitor(round.projectId),
    ).catch(() => undefined);
  }
  logEvent("SOLICITOR_ROUND_OPENED", round.projectId, {
    competitionId: round.id,
    invited,
  });
  return invited;
}

/**
 * The project's live round, brought up to date (like ADR-092 and ADR-097):
 * opened when the project reaches the Solicitor stage; extended when the
 * window ends with no bids; scored at close; ended when a Solicitor is
 * appointed (by this round or otherwise). Null when not under the rule.
 */
export async function currentSolicitorRound(
  projectId: string,
  now: Date = new Date(),
): Promise<Round | null> {
  if (!z.uuid().safeParse(projectId).success) return null;
  let round = await liveRound(projectId);
  if (!round) {
    if (!(await isSolicitorStage(projectId))) return null;
    const { version, settings } = await getPlatformSettings();
    try {
      round = await db.solicitorCompetition.create({
        data: {
          id: randomUUID(),
          projectId,
          opensAt: now,
          closesAt: new Date(now.getTime() + settings.windows.solicitorHours * HOUR_MS),
          settingsVersion: version,
        },
      });
    } catch (error) {
      if (!databaseRule(error)) throw error;
      return liveRound(projectId);
    }
    await inviteEligible(round);
    return round;
  }

  // Appointed (through this round or another way): the round ends.
  const appointment = await db.projectSolicitor.findFirst({
    where: { projectId, status: { in: LIVE_APPOINTMENT } },
    select: { profileId: true },
  });
  if (appointment) {
    await endWithAppointment(round, appointment.profileId, now);
    return null;
  }

  if (round.status === SolicitorCompetitionStatus.OPEN && now >= round.closesAt) {
    const bids = await db.solicitorBid.count({
      where: { competitionId: round.id, status: SolicitorBidStatus.SUBMITTED },
    });
    if (bids === 0) {
      const settings = await settingsFor(round.settingsVersion);
      await db.solicitorCompetition.updateMany({
        where: {
          id: round.id,
          status: SolicitorCompetitionStatus.OPEN,
          closesAt: round.closesAt,
        },
        data: {
          closesAt: new Date(now.getTime() + settings.windows.solicitorHours * HOUR_MS),
        },
      });
    } else {
      await scoreRound(round, now);
    }
    round = await db.solicitorCompetition.findUnique({ where: { id: round.id } });
  }
  return round && !round.endedAt ? round : null;
}

async function endWithAppointment(round: Round, profileId: string | null, now: Date) {
  const winner = round.winnerBidId
    ? await db.solicitorBid.findUnique({
        where: { id: round.winnerBidId },
        select: { id: true, solicitorId: true },
      })
    : null;
  const byRound = !!winner && winner.solicitorId === profileId;
  await db.$transaction(async (tx) => {
    if (byRound) {
      await tx.solicitorBid.updateMany({
        where: { id: winner.id, status: SolicitorBidStatus.SUBMITTED },
        data: { status: SolicitorBidStatus.APPOINTED, decidedAt: now },
      });
    }
    // Bids are decided only once bidding closed (an open round just ends).
    if (round.status !== SolicitorCompetitionStatus.OPEN) {
      await tx.solicitorBid.updateMany({
        where: { competitionId: round.id, status: SolicitorBidStatus.SUBMITTED },
        data: { status: SolicitorBidStatus.NOT_CHOSEN, decidedAt: now },
      });
    }
    await tx.solicitorCompetition.updateMany({
      where: { id: round.id, endedAt: null },
      data: {
        status: byRound
          ? SolicitorCompetitionStatus.APPOINTED
          : SolicitorCompetitionStatus.FAILED,
        endedAt: now,
      },
    });
  });
}

/** Rotation (Brief §7): when each Solicitor was last appointed; 0 = never. */
async function lastAppointed(profileIds: string[]) {
  const rows = await db.projectSolicitor.groupBy({
    by: ["profileId"],
    where: { profileId: { in: profileIds }, acceptedAt: { not: null } },
    _max: { acceptedAt: true },
  });
  return new Map(
    rows.map((row) => [row.profileId ?? "", row._max.acceptedAt?.getTime() ?? 0]),
  );
}

export type SolicitorBidForScoring = {
  id: string;
  solicitorId: string;
  feeGBP: bigint;
  disbursementsGBP: bigint;
};

/**
 * Bids → scoring entries (pure). Fee = fixed fee + disbursements (what the
 * parties pay). Tie-break = time of last appointment (never = 0), so the
 * least recently appointed Solicitor wins an exact tie.
 */
export function solicitorEntriesFor(
  bids: SolicitorBidForScoring[],
  ratings: Map<string, { average: number; count: number }>,
  lastAppointedAt: Map<string, number>,
): ScoreEntry[] {
  return bids.map((bid) => {
    const rating = ratings.get(bid.solicitorId);
    return {
      id: bid.id,
      ownerId: bid.solicitorId,
      values: {
        fee: Number(bid.feeGBP + bid.disbursementsGBP),
        reviews: rating && rating.count > 0 ? rating.average : null,
      },
      tieBreak: lastAppointedAt.get(bid.solicitorId) ?? 0,
    };
  });
}

async function scoreRound(round: Round, now: Date) {
  const bids = await db.solicitorBid.findMany({
    where: { competitionId: round.id, status: SolicitorBidStatus.SUBMITTED },
    select: { id: true, solicitorId: true, feeGBP: true, disbursementsGBP: true },
  });
  const ids = bids.map((bid) => bid.solicitorId);
  const [ratings, last] = await Promise.all([ratingSummaries(ids), lastAppointed(ids)]);
  const run = await runCompetition({
    competition: "SOLICITOR",
    contextId: round.id,
    // Brief §7: an upheld complaint ranks the firm behind clean bids (ADR-104).
    entries: await applyPenalties(solicitorEntriesFor(bids, ratings, last)),
    settingsVersion: round.settingsVersion,
  });
  if (!run.ok)
    throw new Error(`Solicitor round ${round.id} could not be scored: ${run.error}`);
  const winner = run.outcome.winnerId;
  if (!winner) return;
  const moved = await db.solicitorCompetition.updateMany({
    where: { id: round.id, status: SolicitorCompetitionStatus.OPEN, scoringRunId: null },
    data: {
      status: SolicitorCompetitionStatus.DECIDED,
      scoringRunId: run.runId,
      winnerBidId: winner,
      decidedAt: now,
    },
  });
  if (moved.count === 1) await announceWinner(round.projectId, winner);
}

async function announceWinner(projectId: string, bidId: string) {
  const bid = await db.solicitorBid.findUnique({
    where: { id: bidId },
    select: { solicitorId: true, project: { select: { title: true } } },
  });
  if (!bid) return;
  logEvent("SOLICITOR_WINNER", bidId, { projectId });
  await tell(
    bid.solicitorId,
    "solicitor_ranked_first",
    bid.project.title,
    PROJECT_PATH.solicitor(projectId),
  );
}

/** Scheduled job: close and score due rounds; end rounds appointed elsewhere. */
export async function advanceSolicitorCompetitions(
  now: Date = new Date(),
  scope?: { projectIds: string[] },
) {
  const due = await db.solicitorCompetition.findMany({
    where: {
      endedAt: null,
      ...(scope ? { projectId: { in: scope.projectIds } } : {}),
      OR: [
        { status: SolicitorCompetitionStatus.OPEN, closesAt: { lte: now } },
        { status: SolicitorCompetitionStatus.DECIDED },
      ],
    },
    select: { projectId: true },
    take: 200,
  });
  // Projects whose Lead was confirmed but whose round never opened.
  const waiting = await db.investorProject.findMany({
    where: {
      ...(scope ? { id: { in: scope.projectIds } } : {}),
      status: { in: SOLICITOR_STAGE },
      leadProposals: { some: { status: LeadProposalStatus.CONFIRMED } },
      solicitorCompetitions: { none: {} },
    },
    select: { id: true },
    take: 200,
  });
  const ids = new Set([
    ...due.map((row) => row.projectId),
    ...waiting.map((row) => row.id),
  ]);
  for (const projectId of ids) await currentSolicitorRound(projectId, now);
  return { due: ids.size };
}

// ── Bidding (the Solicitor) ─────────────────────────────────────────────

const pounds = z
  .string()
  .trim()
  .regex(/^\d{1,8}(\.\d{1,2})?$/, "Enter an amount in pounds")
  .transform((value) => BigInt(Math.round(Number(value) * 100)));

export const solicitorBidSchema = z
  .object({
    fee: pounds.refine((value) => value > BigInt(0), "Enter your fixed fee"),
    disbursements: pounds,
    disbursementsNote: z
      .string()
      .trim()
      .max(1000, "Keep the note under 1,000 characters")
      .optional()
      .transform((value) => value || null),
    noConflict: z.literal(true, "Confirm you have no conflict with any party"),
  })
  .strict();

export async function submitSolicitorBid(
  solicitor: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ bidId: string }>> {
  if (solicitor.role !== Role.SOLICITOR) return bad("Only Solicitors bid", 403);
  // ADR-109: off in production until the conflict-of-interest sign-off.
  if (!isSolicitorCompetitionEnabled()) return bad(NOT_YET_AVAILABLE, 403);
  const parsed = solicitorBidSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check your bid");
  if (!(await consumeRateLimits("solicitor_bid", limits(solicitor.profileId)))) {
    return bad("Too many changes; wait a minute", 429);
  }
  const round = await currentSolicitorRound(projectId, now);
  if (!round) return bad("This project is not taking Solicitor bids", 404);
  if (round.status !== SolicitorCompetitionStatus.OPEN || now >= round.closesAt) {
    return bad("Bidding for this project has closed", 409);
  }
  const facts = await projectFacts(projectId);
  const eligible = facts ? await solicitorEligibility(solicitor.profileId, facts) : null;
  if (!eligible?.ok) return bad(eligible?.reason ?? "Project not found", 403);
  const content = {
    feeGBP: parsed.data.fee,
    disbursementsGBP: parsed.data.disbursements,
    disbursementsNote: parsed.data.disbursementsNote,
    noConflictConfirmed: true,
  };
  const existing = await db.solicitorBid.findUnique({
    where: {
      competitionId_solicitorId: {
        competitionId: round.id,
        solicitorId: solicitor.profileId,
      },
    },
    select: { id: true, status: true },
  });
  let bidId: string;
  try {
    if (existing) {
      if (existing.status !== SolicitorBidStatus.SUBMITTED) {
        return bad("You withdrew from this round", 409);
      }
      await db.solicitorBid.update({ where: { id: existing.id }, data: content });
      bidId = existing.id;
    } else {
      bidId = randomUUID();
      await db.solicitorBid.create({
        data: {
          id: bidId,
          competitionId: round.id,
          projectId,
          solicitorId: solicitor.profileId,
          firmId: eligible.firmId,
          ...content,
        },
      });
    }
  } catch (error) {
    if (databaseRule(error)) return bad("Bidding for this project has closed", 409);
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: existing ? "SOLICITOR_BID_CHANGED" : "SOLICITOR_BID_SUBMITTED",
    entity: "SolicitorBid",
    entityId: bidId,
    meta: { projectId, competitionId: round.id },
  });
  return { ok: true, data: { bidId } };
}

export async function withdrawSolicitorBid(
  solicitor: Actor,
  projectId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (solicitor.role !== Role.SOLICITOR) return bad("Only Solicitors bid", 403);
  const round = await currentSolicitorRound(projectId, now);
  if (
    !round ||
    round.status !== SolicitorCompetitionStatus.OPEN ||
    now >= round.closesAt
  ) {
    return bad("Bidding for this project has closed", 409);
  }
  const moved = await db.solicitorBid
    .updateMany({
      where: {
        competitionId: round.id,
        solicitorId: solicitor.profileId,
        status: SolicitorBidStatus.SUBMITTED,
      },
      data: {
        status: SolicitorBidStatus.WITHDRAWN,
        decidedAt: now,
        statusReason: "Withdrawn",
      },
    })
    .catch((error) => {
      if (databaseRule(error)) return { count: 0 };
      throw error;
    });
  if (moved.count !== 1) return bad("You have no bid to withdraw", 404);
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "SOLICITOR_BID_WITHDRAWN",
    entity: "InvestorProject",
    entityId: projectId,
    meta: { competitionId: round.id },
  });
  return { ok: true };
}

// ── Conflict (the Lead Investor or the Agent) ───────────────────────────

const conflictSchema = z
  .object({ note: z.string().trim().min(3, "Describe the conflict").max(1000) })
  .strict();

/** The Lead Investor or the Agent raises a conflict about the winning bid. */
export async function raiseSolicitorConflict(
  actor: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  const parsed = conflictSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the details");
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { agentId: true, leadInvestorId: true, title: true },
  });
  if (
    !project ||
    (actor.profileId !== project.agentId && actor.profileId !== project.leadInvestorId)
  ) {
    return bad("Project not found", 404);
  }
  const round = await currentSolicitorRound(projectId, now);
  if (
    !round ||
    round.status !== SolicitorCompetitionStatus.DECIDED ||
    !round.winnerBidId
  ) {
    return bad("There is no chosen Solicitor to raise a conflict about", 409);
  }
  const moved = await db.solicitorBid
    .updateMany({
      where: { id: round.winnerBidId, conflictRaisedBy: null },
      data: {
        conflictRaisedBy: actor.profileId,
        conflictNote: parsed.data.note,
        conflictRaisedAt: now,
      },
    })
    .catch((error) => {
      if (databaseRule(error)) return { count: 0 };
      throw error;
    });
  if (moved.count !== 1) return bad("A conflict was already raised", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_CONFLICT_RAISED",
    entity: "SolicitorBid",
    entityId: round.winnerBidId,
    meta: { projectId },
  });
  return { ok: true };
}

// ── Admin: appoint, exclude, override ───────────────────────────────────

type AdminActor = { profileId: string; legacyUserId: string };

/**
 * Brief §4 step 8: the Admin opens the project workspace for the winner,
 * through the existing instruction (the Solicitor accepts in the app). A
 * raised conflict needs a reason to appoint anyway.
 */
export async function appointSolicitorWinner(
  admin: AdminActor,
  projectId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (
    !(await hasAdminPermission(admin.profileId, AdminPermission.SOLICITOR_MANAGEMENT))
  ) {
    return bad("You need the solicitor management permission", 403);
  }
  if (!isSolicitorCompetitionEnabled()) return bad(NOT_YET_AVAILABLE, 409);
  const round = await currentSolicitorRound(projectId, now);
  if (
    !round ||
    round.status !== SolicitorCompetitionStatus.DECIDED ||
    !round.winnerBidId
  ) {
    return bad("There is no chosen Solicitor to appoint", 409);
  }
  const bid = await db.solicitorBid.findUnique({
    where: { id: round.winnerBidId },
    select: {
      id: true,
      firmId: true,
      conflictRaisedBy: true,
      solicitor: { select: { name: true, legacyUser: { select: { email: true } } } },
    },
  });
  const email = bid?.solicitor.legacyUser?.email;
  if (!bid || !email) return bad("The chosen Solicitor's account is missing", 409);
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  const invited = await inviteSolicitor(
    { ...admin, role: Role.ADMIN },
    projectId,
    {
      email,
      name: bid.solicitor.name ?? "Solicitor",
      firmId: bid.firmId,
      ...(reason ? { overrideReason: reason } : {}),
    },
    now,
    { competition: { follows: bid.conflictRaisedBy === null } },
  );
  if (!invited.ok) return invited;
  const fresh = await db.solicitorCompetition.findUnique({ where: { id: round.id } });
  if (fresh) {
    const appointment = await db.projectSolicitor.findFirst({
      where: { projectId, status: { in: LIVE_APPOINTMENT } },
      select: { profileId: true },
    });
    await endWithAppointment(fresh, appointment?.profileId ?? null, now);
  }
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_WINNER_APPOINTED",
    entity: "SolicitorBid",
    entityId: bid.id,
    meta: {
      projectId,
      competitionId: round.id,
      overConflict: bid.conflictRaisedBy !== null,
    },
  });
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { title: true },
  });
  const losers = await db.solicitorBid.findMany({
    where: { competitionId: round.id, status: SolicitorBidStatus.NOT_CHOSEN },
    select: { solicitorId: true },
  });
  for (const loser of losers) {
    await tell(
      loser.solicitorId,
      "solicitor_not_chosen",
      project?.title ?? "",
      PROJECT_PATH.solicitor(projectId),
    );
  }
  return { ok: true };
}

/** Order of the round's standing bids: override first, then by rank. */
async function nextWinner(round: Round): Promise<string | null> {
  if (!round.scoringRunId) return null;
  const run = await db.scoringRun.findUnique({
    where: { id: round.scoringRunId },
    select: { results: true, winnerEntryId: true, overrideWinnerEntryId: true },
  });
  if (!run) return null;
  const standing = new Set(
    (
      await db.solicitorBid.findMany({
        where: { competitionId: round.id, status: SolicitorBidStatus.SUBMITTED },
        select: { id: true },
      })
    ).map((bid) => bid.id),
  );
  const ranked = (
    Array.isArray(run.results) ? (run.results as unknown as ScoreResult[]) : []
  )
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .map((result) => result.id);
  const first = effectiveWinner(run);
  const order = first ? [first, ...ranked.filter((id) => id !== first)] : ranked;
  return order.find((id) => standing.has(id)) ?? null;
}

/** The Admin excludes the chosen bid (for example a confirmed conflict); the next one wins. */
export async function excludeSolicitorWinner(
  admin: AdminActor,
  projectId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (
    !(await hasAdminPermission(admin.profileId, AdminPermission.SOLICITOR_MANAGEMENT))
  ) {
    return bad("You need the solicitor management permission", 403);
  }
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (reason.length < 3 || reason.length > 500)
    return bad("Give a reason (3 to 500 characters)");
  const round = await currentSolicitorRound(projectId, now);
  if (
    !round ||
    round.status !== SolicitorCompetitionStatus.DECIDED ||
    !round.winnerBidId
  ) {
    return bad("There is no chosen Solicitor to exclude", 409);
  }
  const excludedId = round.winnerBidId;
  const done = await db
    .$transaction(async (tx) => {
      const moved = await tx.solicitorBid.updateMany({
        where: { id: excludedId, status: SolicitorBidStatus.SUBMITTED },
        data: {
          status: SolicitorBidStatus.EXCLUDED,
          statusReason: reason,
          decidedAt: now,
        },
      });
      if (moved.count !== 1) throw new Conflict();
      return true;
    })
    .catch((error) => {
      if (error instanceof Conflict) return false;
      throw error;
    });
  if (!done) return bad("The chosen bid changed; reload and try again", 409);
  const next = await nextWinner(round);
  if (next) {
    await db.solicitorCompetition.updateMany({
      where: { id: round.id, winnerBidId: excludedId, endedAt: null },
      data: { winnerBidId: next },
    });
    await announceWinner(projectId, next);
  } else {
    await db.solicitorCompetition.updateMany({
      where: { id: round.id, endedAt: null },
      data: { status: SolicitorCompetitionStatus.FAILED, endedAt: now },
    });
  }
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_WINNER_EXCLUDED",
    entity: "SolicitorBid",
    entityId: excludedId,
    meta: { projectId, reason, next },
  });
  return { ok: true };
}

/** Brief §7: the Admin picks another standing bid with a reason (recorded on the run). */
export async function overrideSolicitorWinner(
  admin: AdminActor,
  projectId: string,
  bidId: string,
  reason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.PROJECT_OVERSIGHT))) {
    return bad("You need the project oversight permission", 403);
  }
  const round = await currentSolicitorRound(projectId, now);
  if (
    !round ||
    round.status !== SolicitorCompetitionStatus.DECIDED ||
    !round.scoringRunId
  ) {
    return bad("The winner can be changed only once bids are ranked", 409);
  }
  const bid = await db.solicitorBid.findFirst({
    where: { id: bidId, competitionId: round.id, status: SolicitorBidStatus.SUBMITTED },
    select: { id: true },
  });
  if (!bid || bid.id === round.winnerBidId)
    return bad("Choose another standing bid", 409);
  const overridden = await overrideRun(admin, round.scoringRunId, {
    winnerEntryId: bid.id,
    reason: typeof reason === "string" ? reason : "",
  });
  if (!overridden.ok) return overridden;
  await db.solicitorCompetition.updateMany({
    where: { id: round.id, endedAt: null, status: SolicitorCompetitionStatus.DECIDED },
    data: { winnerBidId: bid.id },
  });
  await announceWinner(projectId, bid.id);
  return { ok: true };
}

// ── Views ───────────────────────────────────────────────────────────────

export type SolicitorRoundPhase = "open" | "decided";

/** What the Solicitor sees: open invitations and their own bids. */
export async function solicitorInvitations(solicitor: Actor) {
  if (solicitor.role !== Role.SOLICITOR) return { open: [], mine: [] };
  const live = await db.solicitorCompetition.findMany({
    where: { endedAt: null },
    select: { projectId: true },
    take: 100,
  });
  const open: {
    projectId: string;
    title: string;
    city: string | null;
    closesAt: Date;
    bids: number;
  }[] = [];
  for (const { projectId } of live) {
    const round = await currentSolicitorRound(projectId);
    if (!round || round.status !== SolicitorCompetitionStatus.OPEN) continue;
    const facts = await projectFacts(projectId);
    if (!facts || !(await solicitorEligibility(solicitor.profileId, facts)).ok) continue;
    const [project, bids] = await Promise.all([
      db.investorProject.findUnique({
        where: { id: projectId },
        select: { title: true, listing: { select: { city: true } } },
      }),
      db.solicitorBid.count({
        where: { competitionId: round.id, status: { not: SolicitorBidStatus.WITHDRAWN } },
      }),
    ]);
    if (project) {
      open.push({
        projectId,
        title: project.title,
        city: project.listing.city,
        closesAt: round.closesAt,
        bids,
      });
    }
  }
  const rows = await db.solicitorBid.findMany({
    where: { solicitorId: solicitor.profileId },
    orderBy: { submittedAt: "desc" },
    take: 50,
    select: {
      id: true,
      projectId: true,
      feeGBP: true,
      disbursementsGBP: true,
      disbursementsNote: true,
      status: true,
      statusReason: true,
      project: { select: { title: true } },
      competition: {
        select: { status: true, closesAt: true, scoringRunId: true, winnerBidId: true },
      },
    },
  });
  const mine = await Promise.all(
    rows.map(async (row) => {
      const own = row.competition.scoringRunId
        ? await explainOwnResult(solicitor.profileId, row.competition.scoringRunId)
        : null;
      return {
        ...row,
        title: row.project.title,
        chosen: row.competition.winnerBidId === row.id,
        own: own
          ? {
              runId: own.runId,
              rank: own.result.rank,
              total: own.result.total,
              entries: own.entries,
              breakdown: own.result.breakdown as FactorScore[],
            }
          : null,
      };
    }),
  );
  return { open, mine };
}

/** The Solicitor's own bid on one project (for the bid form). */
export async function myBidFor(solicitor: Actor, projectId: string) {
  if (solicitor.role !== Role.SOLICITOR) return null;
  const round = await currentSolicitorRound(projectId);
  if (!round) return null;
  const facts = await projectFacts(projectId);
  const eligible = facts ? await solicitorEligibility(solicitor.profileId, facts) : null;
  const [bid, project] = await Promise.all([
    db.solicitorBid.findUnique({
      where: {
        competitionId_solicitorId: {
          competitionId: round.id,
          solicitorId: solicitor.profileId,
        },
      },
    }),
    db.investorProject.findUnique({
      where: { id: projectId },
      select: {
        title: true,
        mode: true,
        capitalRequiredGBP: true,
        listing: { select: { city: true, region: true } },
      },
    }),
  ]);
  if (!project || (!bid && !eligible?.ok)) return null;
  return {
    round: { id: round.id, status: round.status, closesAt: round.closesAt },
    project,
    eligible: eligible ?? { ok: false as const, reason: "Project not found" },
    bid,
  };
}

/**
 * The project's parties (Lead Investor, Agent): a count while bidding; then
 * the chosen firm with its confirmed fee and disbursements (they pay it).
 */
export async function solicitorRoundForParty(viewer: Actor, projectId: string) {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { agentId: true, leadInvestorId: true },
  });
  if (!project) return null;
  const role =
    viewer.profileId === project.leadInvestorId
      ? "LEAD"
      : viewer.profileId === project.agentId
        ? "AGENT"
        : null;
  if (!role) return null;
  const round = await currentSolicitorRound(projectId);
  if (!round) return null;
  const bids = await db.solicitorBid.count({
    where: { competitionId: round.id, status: { not: SolicitorBidStatus.WITHDRAWN } },
  });
  const winner =
    round.status === SolicitorCompetitionStatus.DECIDED && round.winnerBidId
      ? await db.solicitorBid.findUnique({
          where: { id: round.winnerBidId },
          select: {
            feeGBP: true,
            disbursementsGBP: true,
            disbursementsNote: true,
            conflictRaisedBy: true,
            firm: { select: { name: true } },
            solicitor: {
              select: { name: true, userProfile: { select: { publicId: true } } },
            },
          },
        })
      : null;
  return {
    role,
    phase: (round.status === SolicitorCompetitionStatus.OPEN
      ? "open"
      : "decided") as SolicitorRoundPhase,
    closesAt: round.closesAt,
    bids,
    winner: winner
      ? {
          firm: winner.firm.name,
          solicitorPublicId: winner.solicitor.userProfile?.publicId ?? null,
          feeGBP: winner.feeGBP,
          disbursementsGBP: winner.disbursementsGBP,
          disbursementsNote: winner.disbursementsNote,
          conflictRaised: winner.conflictRaisedBy !== null,
        }
      : null,
  };
}

/** Live Solicitor rounds with bids and scores, for the Admin. */
export async function liveSolicitorRoundsForAdmin() {
  const live = await db.solicitorCompetition.findMany({
    where: { endedAt: null },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { projectId: true },
  });
  const out = [];
  for (const { projectId } of live) {
    const round = await currentSolicitorRound(projectId);
    if (!round) continue;
    const [project, bids, run] = await Promise.all([
      db.investorProject.findUnique({
        where: { id: projectId },
        select: { title: true },
      }),
      db.solicitorBid.findMany({
        where: { competitionId: round.id },
        orderBy: { submittedAt: "asc" },
        select: {
          id: true,
          feeGBP: true,
          disbursementsGBP: true,
          status: true,
          conflictNote: true,
          conflictRaisedBy: true,
          firm: { select: { name: true } },
          solicitor: { select: { name: true } },
        },
      }),
      round.scoringRunId
        ? db.scoringRun.findUnique({
            where: { id: round.scoringRunId },
            select: { results: true },
          })
        : Promise.resolve(null),
    ]);
    const results = Array.isArray(run?.results)
      ? (run.results as unknown as ScoreResult[])
      : [];
    const scores = new Map(results.map((result) => [result.id, result]));
    out.push({
      ...round,
      title: project?.title ?? "",
      bids: bids.map((bid) => ({ ...bid, score: scores.get(bid.id) ?? null })),
    });
  }
  return out;
}

/** Rounds whose winner waits for the Admin to appoint (dashboard count). */
export async function countSolicitorWinnersToAppoint(): Promise<number> {
  return db.solicitorCompetition.count({
    where: { endedAt: null, status: SolicitorCompetitionStatus.DECIDED },
  });
}

/** The appointed bid's confirmed fee (fee layer 2, Brief §6), for the agreement. */
export async function confirmedSolicitorFee(projectId: string) {
  return db.solicitorBid.findFirst({
    where: { projectId, status: SolicitorBidStatus.APPOINTED },
    select: {
      feeGBP: true,
      disbursementsGBP: true,
      disbursementsNote: true,
      firm: { select: { name: true } },
    },
  });
}
