import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import {
  AdminPermission,
  CoInvestorOfferStatus,
  CoInvestorProofStatus,
  CoInvestorRoundStatus,
  InvestorProjectStatus,
  KycStatus,
  LeadProposalStatus,
  PledgeState,
  Role,
} from "@/generated/prisma/enums";
import { areCoInvestorOffersEnabled, NOT_YET_AVAILABLE } from "@/env";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { sendProjectEmail, type ProjectNotice } from "@/services/email/mailer";
import type { ServiceResult } from "@/services/landlord/listings";
import { notifyProfile, poundsToPence } from "@/services/landlord/marketplace";
import { subscriptionState } from "@/services/billing/subscriptions";
import { deliverOnce } from "@/services/notifications/deliveries";
import { bad, databaseRule, PROJECT_PATH, type Actor } from "@/services/projects/common";
import { assertNoInvestmentPayments } from "@/services/projects/pledges";
import { applyPenalties } from "@/services/reputation/complaints";
import { ratingSummaries, type RatingSummary } from "@/services/reviews/reviews";
import type { ScoreEntry, ScoreResult } from "@/services/scoring/engine";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
  type AdminActor,
} from "@/services/scoring/platformSettings";
import { runCompetition } from "@/services/scoring/runs";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";
import { createDownloadLink } from "@/services/uploads/pipeline";

/**
 * The Co-Investor competition (Developer Brief v3.0 §4 step 9, §7; ADR-103).
 * On a project whose Lead Investor won the Lead competition (ADR-097), once
 * the Lead has pledged, Co-Investors send sealed offers: an amount and the
 * share of the profit they ask. When the window closes the deterministic
 * engine (ADR-091) ranks them on amount, the lower share asked, reviews and
 * proof of funds, and the offers fill the unfunded amount top-down. The last
 * accepted offer may be part-filled. An accepted offer becomes a pledge; the
 * database lets Co-Investors join these projects only that way. If the
 * target is not filled, a new round opens.
 *
 * The brief says "AI ranks offers". The ranking is the published formula
 * (OD-16): each offerer sees how their offer was scored. An Admin removes
 * obvious problems, with a reason.
 */

const HOUR_MS = 3_600_000;
const ZERO = BigInt(0);

type Round = Prisma.CoInvestorRoundGetPayload<object>;
class Conflict extends Error {}

const limits = (profileId: string): LimitSpec[] => [
  { kind: "user", identifier: profileId, windowSeconds: 60, limit: 10 },
  { kind: "user", identifier: profileId, windowSeconds: 3600, limit: 60 },
];

/**
 * Automatic steps have no acting user, so they are not in the audit log; the
 * round, the offers and the stored scoring run are their record.
 */
function logEvent(action: string, entityId: string, meta: Record<string, unknown>) {
  console.info(JSON.stringify({ event: "co_investor_round", action, entityId, ...meta }));
}

async function tell(
  profileId: string,
  notice: ProjectNotice,
  title: string,
  path: string,
) {
  await notifyProfile(profileId, "project.update", (to) =>
    sendProjectEmail({ to, notice, projectTitle: title, path }),
  ).catch(() => undefined);
}

async function settingsFor(version: number) {
  return (await getPlatformSettingsAt(version))?.settings ?? DEFAULT_PLATFORM_SETTINGS;
}

async function liveTotal(
  projectId: string,
  client: Prisma.TransactionClient | typeof db = db,
): Promise<bigint> {
  const result = await client.projectPledge.aggregate({
    where: { projectId, status: { in: [PledgeState.PLEDGED, PledgeState.BINDING] } },
    _sum: { amountGBP: true },
  });
  return result._sum.amountGBP ?? ZERO;
}

/** Whether Co-Investors join this project by competition (its Lead won the Lead round). */
export async function isCoInvestorProject(projectId: string): Promise<boolean> {
  if (!z.uuid().safeParse(projectId).success) return false;
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { leadInvestorId: true },
  });
  if (!project?.leadInvestorId) return false;
  const confirmed = await db.leadProposal.count({
    where: {
      projectId,
      investorId: project.leadInvestorId,
      status: LeadProposalStatus.CONFIRMED,
    },
  });
  return confirmed > 0;
}

type Stage = {
  title: string;
  capitalGBP: bigint;
  minimumGBP: bigint;
  remainingGBP: bigint;
  leadCommitted: boolean;
  /** Raising money: open, before the deadline, not yet fully pledged. */
  raising: boolean;
};

async function stageOf(projectId: string, now: Date): Promise<Stage | null> {
  if (!(await isCoInvestorProject(projectId))) return null;
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: {
      title: true,
      status: true,
      capitalRequiredGBP: true,
      minimumPledgeGBP: true,
      fundingDeadline: true,
      leadInvestorId: true,
    },
  });
  if (!project) return null;
  const [total, lead] = await Promise.all([
    liveTotal(projectId),
    db.projectPledge.count({
      where: {
        projectId,
        investorId: project.leadInvestorId ?? "",
        status: { in: [PledgeState.PLEDGED, PledgeState.BINDING] },
      },
    }),
  ]);
  const remaining = project.capitalRequiredGBP - total;
  return {
    title: project.title,
    capitalGBP: project.capitalRequiredGBP,
    minimumGBP: project.minimumPledgeGBP,
    remainingGBP: remaining,
    leadCommitted: lead > 0,
    raising:
      project.status === InvestorProjectStatus.OPEN_FOR_INVESTMENT &&
      project.fundingDeadline > now &&
      remaining > ZERO,
  };
}

async function liveRound(projectId: string) {
  return db.coInvestorRound.findFirst({ where: { projectId, endedAt: null } });
}

/**
 * Tells the investors who registered interest that offers are open (best
 * effort, once each). Subscriber perk (ADR-104, Brief §7/§10, Proposed):
 * with `perks.earlyNoticeHours` set, paying subscribers hear at once and
 * everyone else that many hours later, from the hourly job.
 */
async function announce(round: Round, title: string, now: Date = new Date()) {
  const interested = await db.projectInterest.findMany({
    where: { projectId: round.projectId, withdrawnAt: null },
    select: { investorId: true },
    take: 500,
  });
  const lead = await db.investorProject.findUnique({
    where: { id: round.projectId },
    select: { leadInvestorId: true },
  });
  const { settings } = await getPlatformSettings();
  const hours = settings.perks.earlyNoticeHours;
  const everyone =
    hours === 0 || now.getTime() >= round.opensAt.getTime() + hours * HOUR_MS;
  let told = 0;
  for (const { investorId } of interested) {
    if (investorId === lead?.leadInvestorId) continue;
    if (!everyone && !(await isSubscriber(investorId))) continue;
    const outcome = await deliverOnce({
      profileId: investorId,
      eventKey: "project.update",
      dedupeKey: `co_investor_round:${round.id}:open`,
      send: (to) =>
        sendProjectEmail({
          to,
          notice: "co_investor_round_open",
          projectTitle: title,
          path: PROJECT_PATH.investor(round.projectId),
        }),
    }).catch(() => "failed" as const);
    if (outcome === "sent") told += 1;
  }
  logEvent("ROUND_ANNOUNCED", round.projectId, { roundId: round.id, told, everyone });
}

async function isSubscriber(profileId: string): Promise<boolean> {
  const state = await subscriptionState({ profileId, role: Role.INVESTOR }).catch(
    () => null,
  );
  return state?.state === "active" || state?.state === "grace";
}

/**
 * The project's live round, brought up to date (like ADR-097 and ADR-099):
 * opened once the Lead has pledged and money is still needed; extended when
 * the window ends with no offers (or the Lead's pledge is missing); decided
 * at close; failed when the project stops raising. Null when the project is
 * not under the rule or nothing is live.
 */
export async function currentCoInvestorRound(
  projectId: string,
  now: Date = new Date(),
): Promise<Round | null> {
  const stage = await stageOf(projectId, now);
  if (!stage) return null;
  let round = await liveRound(projectId);
  if (!round) {
    if (!stage.raising || !stage.leadCommitted) return null;
    const { version, settings } = await getPlatformSettings();
    try {
      round = await db.coInvestorRound.create({
        data: {
          id: randomUUID(),
          projectId,
          opensAt: now,
          closesAt: new Date(now.getTime() + settings.windows.coInvestorHours * HOUR_MS),
          settingsVersion: version,
        },
      });
    } catch (error) {
      if (!databaseRule(error)) throw error;
      return liveRound(projectId);
    }
    await announce(round, stage.title, now);
    return round;
  }

  if (!stage.raising) {
    await failRound(
      round,
      now,
      stage.remainingGBP <= ZERO
        ? "The project is fully pledged"
        : "The project stopped raising money",
    );
    return null;
  }
  if (now < round.closesAt) return round;

  const offers = await db.coInvestorOffer.count({
    where: { roundId: round.id, status: CoInvestorOfferStatus.SUBMITTED },
  });
  if (offers === 0 || !stage.leadCommitted) {
    // Nothing to rank yet (or the Lead's pledge is missing): wait another window.
    const settings = await settingsFor(round.settingsVersion);
    await db.coInvestorRound.updateMany({
      where: {
        id: round.id,
        status: CoInvestorRoundStatus.OPEN,
        closesAt: round.closesAt,
      },
      data: {
        closesAt: new Date(now.getTime() + settings.windows.coInvestorHours * HOUR_MS),
      },
    });
    const extended = await db.coInvestorRound.findUnique({ where: { id: round.id } });
    return extended && !extended.endedAt ? extended : null;
  }
  await decideRound(round, stage.title, now);
  return null;
}

async function failRound(round: Round, now: Date, reason: string) {
  await db.$transaction(async (tx) => {
    const ended = await tx.coInvestorRound.updateMany({
      where: { id: round.id, endedAt: null },
      data: { status: CoInvestorRoundStatus.FAILED, endedAt: now, endedReason: reason },
    });
    if (ended.count !== 1) return;
    await tx.coInvestorOffer.updateMany({
      where: { roundId: round.id, status: CoInvestorOfferStatus.SUBMITTED },
      data: {
        status: CoInvestorOfferStatus.NOT_CHOSEN,
        decidedAt: now,
        statusReason: reason,
      },
    });
  });
  logEvent("ROUND_FAILED", round.projectId, { roundId: round.id, reason });
}

export type CoInvestorOfferForScoring = {
  id: string;
  investorId: string;
  amountGBP: bigint;
  shareBasisPoints: number;
  proofStatus: CoInvestorProofStatus;
  submittedAt: Date;
};

/**
 * Offers → scoring entries (pure). Proof of funds scores 100 once an Admin
 * has checked it; none, unchecked or not accepted scores 0. An exact tie goes
 * to the earlier offer.
 */
export function coInvestorEntriesFor(
  offers: CoInvestorOfferForScoring[],
  ratings: Map<string, RatingSummary>,
): ScoreEntry[] {
  return offers.map((offer) => {
    const rating = ratings.get(offer.investorId);
    return {
      id: offer.id,
      ownerId: offer.investorId,
      values: {
        amount: Number(offer.amountGBP),
        share: offer.shareBasisPoints,
        reviews: rating && rating.count > 0 ? rating.average : null,
        proofOfFunds: offer.proofStatus === CoInvestorProofStatus.APPROVED ? 100 : null,
      },
      tieBreak: offer.submittedAt.getTime(),
    };
  });
}

/**
 * Top-down fill (pure): each offer in rank order takes what it offered or
 * what is left, whichever is less, until the target is met.
 */
export function fillTopDown(
  ranked: { id: string; amountGBP: bigint }[],
  targetGBP: bigint,
): { id: string; acceptedGBP: bigint | null }[] {
  let left = targetGBP;
  return ranked.map((offer) => {
    if (left <= ZERO) return { id: offer.id, acceptedGBP: null };
    const take = offer.amountGBP < left ? offer.amountGBP : left;
    left -= take;
    return { id: offer.id, acceptedGBP: take };
  });
}

async function decideRound(round: Round, title: string, now: Date) {
  // Only active, KYC-approved investors can be accepted.
  const standing = await db.coInvestorOffer.findMany({
    where: { roundId: round.id, status: CoInvestorOfferStatus.SUBMITTED },
    select: {
      id: true,
      investorId: true,
      amountGBP: true,
      shareBasisPoints: true,
      proofStatus: true,
      submittedAt: true,
      investor: { select: { active: true, kycStatus: true, role: true } },
    },
  });
  const ineligible = standing.filter(
    (offer) =>
      !offer.investor.active ||
      offer.investor.role !== Role.INVESTOR ||
      offer.investor.kycStatus !== KycStatus.APPROVED,
  );
  const eligible = standing.filter((offer) => !ineligible.includes(offer));
  if (eligible.length === 0) {
    await db.coInvestorOffer.updateMany({
      where: {
        id: { in: ineligible.map((offer) => offer.id) },
        status: CoInvestorOfferStatus.SUBMITTED,
      },
      data: {
        status: CoInvestorOfferStatus.EXCLUDED,
        decidedAt: now,
        statusReason: "No longer eligible to invest (account or identity check)",
      },
    });
    return;
  }
  const ratings = await ratingSummaries(eligible.map((offer) => offer.investorId));
  const run = await runCompetition({
    competition: "CO_INVESTOR",
    contextId: round.id,
    // Brief §7: an upheld complaint ranks the offer behind clean ones (ADR-104).
    entries: await applyPenalties(coInvestorEntriesFor(eligible, ratings), now),
    settingsVersion: round.settingsVersion,
  });
  if (!run.ok)
    throw new Error(`Co-Investor round ${round.id} could not be scored: ${run.error}`);
  const byId = new Map(eligible.map((offer) => [offer.id, offer]));
  const ranked = run.outcome.results
    .map((result) => byId.get(result.id))
    .filter((offer): offer is (typeof eligible)[number] => offer !== undefined);

  let accepted: { investorId: string; acceptedGBP: bigint }[] = [];
  let notChosen: string[] = [];
  try {
    await db.$transaction(async (tx) => {
      // The pledge trigger locks the project row; the remainder is read under that lock.
      await tx.$queryRaw`SELECT id FROM public.investor_projects WHERE id = ${round.projectId}::uuid FOR UPDATE`;
      const project = await tx.investorProject.findUniqueOrThrow({
        where: { id: round.projectId },
        select: { capitalRequiredGBP: true },
      });
      const target = project.capitalRequiredGBP - (await liveTotal(round.projectId, tx));
      if (target <= ZERO) throw new Conflict();
      const plan = fillTopDown(ranked, target);
      const filled = plan.reduce((sum, step) => sum + (step.acceptedGBP ?? ZERO), ZERO);
      // The round is decided first: offers are decided only after it (database rule).
      const ended = await tx.coInvestorRound.updateMany({
        where: { id: round.id, status: CoInvestorRoundStatus.OPEN },
        data: {
          status: CoInvestorRoundStatus.DECIDED,
          scoringRunId: run.runId,
          targetGBP: target,
          filledGBP: filled,
          endedAt: now,
        },
      });
      if (ended.count !== 1) throw new Conflict();
      accepted = [];
      notChosen = [];
      for (const step of plan) {
        const offer = byId.get(step.id)!;
        if (step.acceptedGBP === null) {
          const moved = await tx.coInvestorOffer.updateMany({
            where: { id: offer.id, status: CoInvestorOfferStatus.SUBMITTED },
            data: {
              status: CoInvestorOfferStatus.NOT_CHOSEN,
              decidedAt: now,
              statusReason: "The funding target was filled by higher-ranked offers",
            },
          });
          if (moved.count !== 1) throw new Conflict();
          notChosen.push(offer.investorId);
          continue;
        }
        const pledgeId = randomUUID();
        const moved = await tx.coInvestorOffer.updateMany({
          where: { id: offer.id, status: CoInvestorOfferStatus.SUBMITTED },
          data: {
            status: CoInvestorOfferStatus.ACCEPTED,
            acceptedGBP: step.acceptedGBP,
            pledgeId,
            decidedAt: now,
            ...(step.acceptedGBP < offer.amountGBP
              ? {
                  statusReason: "Part-filled: the last amount needed to reach the target",
                }
              : {}),
          },
        });
        if (moved.count !== 1) throw new Conflict();
        await tx.projectPledge.create({
          data: {
            id: pledgeId,
            projectId: round.projectId,
            investorId: offer.investorId,
            amountGBP: step.acceptedGBP,
            idempotencyKey: `offer_${offer.id}`,
          },
        });
        accepted.push({ investorId: offer.investorId, acceptedGBP: step.acceptedGBP });
      }
      if (ineligible.length > 0) {
        await tx.coInvestorOffer.updateMany({
          where: {
            id: { in: ineligible.map((offer) => offer.id) },
            status: CoInvestorOfferStatus.SUBMITTED,
          },
          data: {
            status: CoInvestorOfferStatus.EXCLUDED,
            decidedAt: now,
            statusReason: "No longer eligible to invest (account or identity check)",
          },
        });
      }
    });
  } catch (error) {
    // Another visitor or the job decided the round first.
    if (error instanceof Conflict) return;
    throw error;
  }
  logEvent("ROUND_DECIDED", round.projectId, {
    roundId: round.id,
    accepted: accepted.length,
    notChosen: notChosen.length,
  });
  const path = PROJECT_PATH.investor(round.projectId);
  for (const { investorId } of accepted)
    await tell(investorId, "co_investor_accepted", title, path);
  for (const investorId of notChosen)
    await tell(investorId, "co_investor_not_chosen", title, path);
}

/** Scheduled job: decide closed rounds and open rounds where money is needed. */
export async function advanceCoInvestorRounds(
  now: Date = new Date(),
  /** Limit to these projects (a manual run for one project; tests). */
  scope?: string[],
) {
  const [due, raising] = await Promise.all([
    db.coInvestorRound.findMany({
      where: {
        endedAt: null,
        closesAt: { lte: now },
        ...(scope ? { projectId: { in: scope } } : {}),
      },
      select: { projectId: true },
      take: 200,
    }),
    db.investorProject.findMany({
      where: {
        status: InvestorProjectStatus.OPEN_FOR_INVESTMENT,
        fundingDeadline: { gt: now },
        leadProposals: { some: { status: LeadProposalStatus.CONFIRMED } },
        coInvestorRounds: { none: { endedAt: null } },
        ...(scope ? { id: { in: scope } } : {}),
      },
      select: { id: true },
      take: 200,
    }),
  ]);
  const ids = [
    ...new Set([...due.map((row) => row.projectId), ...raising.map((row) => row.id)]),
  ];
  let moved = 0;
  for (const projectId of ids) {
    try {
      await currentCoInvestorRound(projectId, now);
      moved += 1;
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "co_investor_round",
          action: "ADVANCE_FAILED",
          entityId: projectId,
          error: error instanceof Error ? error.message : "unknown",
        }),
      );
    }
  }
  // Subscriber perk: everyone else hears once the early-notice hours pass.
  let lateNotices = 0;
  const { settings } = await getPlatformSettings();
  const hours = settings.perks.earlyNoticeHours;
  if (hours > 0) {
    const late = await db.coInvestorRound.findMany({
      where: {
        status: CoInvestorRoundStatus.OPEN,
        endedAt: null,
        // Within a day of the notice time; dedupe stops repeats anyway.
        opensAt: {
          lte: new Date(now.getTime() - hours * HOUR_MS),
          gte: new Date(now.getTime() - (hours + 24) * HOUR_MS),
        },
        ...(scope ? { projectId: { in: scope } } : {}),
      },
      include: { project: { select: { title: true } } },
      take: 200,
    });
    for (const round of late) {
      await announce(round, round.project.title, now).catch(() => undefined);
      lateNotices += 1;
    }
  }
  return { checked: ids.length, moved, lateNotices };
}

// ── Offers ──────────────────────────────────────────────────────────────

export const coInvestorOfferSchema = z
  .object({
    amount: z.unknown().transform((raw, ctx): bigint => {
      const pence = poundsToPence(raw);
      if (pence === null || pence <= ZERO) {
        ctx.addIssue({ code: "custom", message: "Amount: enter pounds" });
        return z.NEVER;
      }
      return pence;
    }),
    sharePercent: z.coerce
      .number({ error: "Profit share: enter a percentage" })
      .min(0.01, "Profit share: between 0.01 and 100")
      .max(100, "Profit share: between 0.01 and 100")
      .transform((value) => Math.round(value * 100)),
    proofFileId: z
      .string()
      .optional()
      .transform((value) => (value ? value : null))
      .pipe(z.uuid({ error: "Upload your proof of funds again" }).nullable()),
  })
  .strict();

/** Sends or changes the Co-Investor's sealed offer while the round is open. */
export async function submitCoInvestorOffer(
  investor: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ offerId: string }>> {
  assertNoInvestmentPayments();
  if (investor.role !== Role.INVESTOR) return bad("Only investors make offers", 403);
  // ADR-109: off in production until the FCA and overseas-investor sign-offs.
  if (!areCoInvestorOffersEnabled()) return bad(NOT_YET_AVAILABLE, 403);
  const parsed = coInvestorOfferSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check your offer");
  if (!(await consumeRateLimits("co_investor_offer", limits(investor.profileId)))) {
    return bad("Too many changes; wait a minute", 429);
  }
  const me = await db.profile.findUnique({
    where: { id: investor.profileId },
    select: { active: true, kycStatus: true },
  });
  if (!me?.active || me.kycStatus !== KycStatus.APPROVED) {
    return bad("Complete identity verification (KYC) before making an offer", 403);
  }
  const round = await currentCoInvestorRound(projectId, now);
  if (!round || round.status !== CoInvestorRoundStatus.OPEN || now >= round.closesAt) {
    return bad("This project is not taking Co-Investor offers at the moment", 409);
  }
  const stage = await stageOf(projectId, now);
  if (!stage) return bad("Project not found", 404);
  const lead = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { leadInvestorId: true },
  });
  if (lead?.leadInvestorId === investor.profileId) {
    return bad("As Lead Investor you pledge directly", 409);
  }
  const alreadyIn = await db.projectPledge.count({
    where: {
      projectId,
      investorId: investor.profileId,
      status: { in: [PledgeState.PLEDGED, PledgeState.BINDING] },
    },
  });
  if (alreadyIn > 0) return bad("You already have a pledge on this project", 409);
  const { amount, sharePercent, proofFileId } = parsed.data;
  if (amount > stage.remainingGBP) {
    return bad(`At most ${formatGBP(stage.remainingGBP)} is still unfunded`, 409);
  }
  const floor =
    stage.minimumGBP < stage.remainingGBP ? stage.minimumGBP : stage.remainingGBP;
  if (amount < floor) return bad(`The minimum offer is ${formatGBP(floor)}`, 409);
  if (proofFileId) {
    const file = await db.uploadedFile.findFirst({
      where: {
        id: proofFileId,
        ownerId: investor.profileId,
        purpose: "document",
        status: "AVAILABLE",
      },
      select: { id: true },
    });
    if (!file)
      return bad("Upload your proof of funds again; that file is not available", 409);
  }

  const existing = await db.coInvestorOffer.findUnique({
    where: { roundId_investorId: { roundId: round.id, investorId: investor.profileId } },
    select: { id: true, status: true, proofFileId: true },
  });
  let offerId: string;
  try {
    if (existing) {
      if (existing.status !== CoInvestorOfferStatus.SUBMITTED) {
        return bad("You withdrew from this round", 409);
      }
      // No new file keeps the proof already sent; a new one is checked again.
      const newProof = proofFileId !== null && existing.proofFileId !== proofFileId;
      await db.coInvestorOffer.update({
        where: { id: existing.id },
        data: {
          amountGBP: amount,
          shareBasisPoints: sharePercent,
          ...(newProof
            ? {
                proofFileId,
                proofStatus: proofFileId
                  ? CoInvestorProofStatus.PENDING
                  : CoInvestorProofStatus.NONE,
                proofDecidedBy: null,
                proofDecidedAt: null,
                proofReason: null,
              }
            : {}),
        },
      });
      offerId = existing.id;
    } else {
      offerId = randomUUID();
      await db.coInvestorOffer.create({
        data: {
          id: offerId,
          roundId: round.id,
          projectId,
          investorId: investor.profileId,
          amountGBP: amount,
          shareBasisPoints: sharePercent,
          proofFileId,
          proofStatus: proofFileId
            ? CoInvestorProofStatus.PENDING
            : CoInvestorProofStatus.NONE,
        },
      });
    }
  } catch (error) {
    const rule = databaseRule(error);
    if (rule) return bad("Offers for this project have closed", 409);
    throw error;
  }
  await writeAudit({
    actorUserId: investor.legacyUserId,
    action: existing ? "CO_INVESTOR_OFFER_CHANGED" : "CO_INVESTOR_OFFER_SUBMITTED",
    entity: "CoInvestorOffer",
    entityId: offerId,
    meta: { projectId, roundId: round.id },
  });
  return { ok: true, data: { offerId } };
}

export async function withdrawCoInvestorOffer(
  investor: Actor,
  projectId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (investor.role !== Role.INVESTOR) return bad("Only investors make offers", 403);
  const round = await currentCoInvestorRound(projectId, now);
  if (!round || now >= round.closesAt)
    return bad("Offers for this project have closed", 409);
  const moved = await db.coInvestorOffer
    .updateMany({
      where: {
        roundId: round.id,
        investorId: investor.profileId,
        status: CoInvestorOfferStatus.SUBMITTED,
      },
      data: { status: CoInvestorOfferStatus.WITHDRAWN },
    })
    .catch((error) => {
      if (databaseRule(error)) return { count: 0 };
      throw error;
    });
  if (moved.count !== 1) return bad("You have no offer to withdraw", 409);
  await writeAudit({
    actorUserId: investor.legacyUserId,
    action: "CO_INVESTOR_OFFER_WITHDRAWN",
    entity: "InvestorProject",
    entityId: projectId,
    meta: { roundId: round.id },
  });
  return { ok: true };
}

function formatGBP(pence: bigint): string {
  const pounds = Number(pence) / 100;
  return `£${pounds.toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

// ── Admin ───────────────────────────────────────────────────────────────

const reasonSchema = z
  .string()
  .trim()
  .min(10, "Give a reason of at least 10 characters")
  .max(500, "Keep the reason under 500 characters");

/**
 * Brief §4 step 9: an Admin removes an obvious problem, with a reason. An
 * offer still in the round is excluded from ranking; an accepted one is
 * excluded and its pledge cancelled (only before it is signed), so a new
 * round can fill the gap.
 */
export async function excludeCoInvestorOffer(
  admin: AdminActor,
  offerId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.PROJECT_OVERSIGHT))) {
    return bad("You need the project oversight permission", 403);
  }
  if (!z.uuid().safeParse(offerId).success) return bad("Offer not found", 404);
  const reason = reasonSchema.safeParse(rawReason);
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const offer = await db.coInvestorOffer.findUnique({
    where: { id: offerId },
    select: {
      status: true,
      pledgeId: true,
      investorId: true,
      projectId: true,
      project: { select: { title: true } },
    },
  });
  if (!offer) return bad("Offer not found", 404);
  if (
    offer.status !== CoInvestorOfferStatus.SUBMITTED &&
    offer.status !== CoInvestorOfferStatus.ACCEPTED
  ) {
    return bad("Only an offer in the round or an accepted offer can be removed", 409);
  }
  try {
    await db.$transaction(async (tx) => {
      if (offer.status === CoInvestorOfferStatus.ACCEPTED && offer.pledgeId) {
        const cancelled = await tx.projectPledge.updateMany({
          where: { id: offer.pledgeId, status: PledgeState.PLEDGED },
          data: {
            status: PledgeState.CANCELLED,
            endedAt: now,
            endedReason: `Removed by PropLink: ${reason.data}`.slice(0, 500),
          },
        });
        if (cancelled.count !== 1) throw new Conflict();
      }
      const moved = await tx.coInvestorOffer.updateMany({
        where: { id: offerId, status: offer.status },
        data: {
          status: CoInvestorOfferStatus.EXCLUDED,
          statusReason: reason.data,
          decidedAt: now,
        },
      });
      if (moved.count !== 1) throw new Conflict();
    });
  } catch (error) {
    if (error instanceof Conflict) {
      return bad("This offer changed, or its pledge is already signed or ended", 409);
    }
    if (databaseRule(error)) {
      return bad("Its pledge is in an agreement out for signature; void that first", 409);
    }
    throw error;
  }
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "CO_INVESTOR_OFFER_EXCLUDED",
    entity: "CoInvestorOffer",
    entityId: offerId,
    meta: {
      projectId: offer.projectId,
      wasAccepted: offer.status === "ACCEPTED",
      reason: reason.data,
    },
  });
  await tell(
    offer.investorId,
    "co_investor_excluded",
    offer.project.title,
    PROJECT_PATH.investor(offer.projectId),
  );
  // A cancelled accepted pledge leaves a gap: a new round opens for it.
  await currentCoInvestorRound(offer.projectId, now);
  return { ok: true };
}

const proofDecisionSchema = z
  .object({ approve: z.boolean(), reason: z.string().trim().max(500).optional() })
  .strict()
  .refine((value) => value.approve || (value.reason?.length ?? 0) >= 3, {
    message: "Give a reason for not accepting it",
  });

/** An Admin checks an optional Co-Investor proof of funds (Brief §7, §8). */
export async function decideCoInvestorProof(
  admin: AdminActor,
  offerId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.VERIFICATION))) {
    return bad("You need the verification permission", 403);
  }
  const parsed = proofDecisionSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check the decision");
  if (!z.uuid().safeParse(offerId).success) return bad("Offer not found", 404);
  const moved = await db.coInvestorOffer
    .updateMany({
      where: { id: offerId, proofStatus: CoInvestorProofStatus.PENDING },
      data: {
        proofStatus: parsed.data.approve
          ? CoInvestorProofStatus.APPROVED
          : CoInvestorProofStatus.REJECTED,
        proofDecidedBy: admin.profileId,
        proofDecidedAt: now,
        proofReason: parsed.data.reason ? parsed.data.reason : null,
      },
    })
    .catch((error) => {
      if (databaseRule(error)) return { count: 0 };
      throw error;
    });
  if (moved.count !== 1) return bad("This proof was already decided", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: parsed.data.approve
      ? "CO_INVESTOR_PROOF_APPROVED"
      : "CO_INVESTOR_PROOF_REJECTED",
    entity: "CoInvestorOffer",
    entityId: offerId,
    meta: { reason: parsed.data.reason ?? null },
  });
  return { ok: true };
}

export async function coInvestorProofLink(
  admin: AdminActor,
  offerId: string,
): Promise<ServiceResult<{ url: string }>> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.VERIFICATION))) {
    return bad("You need the verification permission", 403);
  }
  if (!z.uuid().safeParse(offerId).success) return bad("Offer not found", 404);
  const offer = await db.coInvestorOffer.findUnique({
    where: { id: offerId },
    select: { proofFileId: true, projectId: true },
  });
  if (!offer?.proofFileId) return bad("Offer not found", 404);
  const link = await createDownloadLink(
    { profileId: admin.profileId, role: Role.ADMIN },
    offer.proofFileId,
  );
  if (!link.ok) return bad("This file is not available", 404);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "CO_INVESTOR_PROOF_VIEWED",
    entity: "CoInvestorOffer",
    entityId: offerId,
    meta: { projectId: offer.projectId },
  });
  return { ok: true, data: { url: link.url } };
}

/** Rounds for the Admin page: live ones and the last decided, with every offer. */
export async function coInvestorRoundsForAdmin() {
  const rounds = await db.coInvestorRound.findMany({
    orderBy: [{ endedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
    take: 30,
    select: {
      id: true,
      projectId: true,
      status: true,
      closesAt: true,
      targetGBP: true,
      filledGBP: true,
      endedAt: true,
      endedReason: true,
      project: { select: { title: true } },
      offers: {
        orderBy: { submittedAt: "asc" },
        select: {
          id: true,
          amountGBP: true,
          shareBasisPoints: true,
          proofStatus: true,
          status: true,
          statusReason: true,
          acceptedGBP: true,
          investor: { select: { name: true } },
        },
      },
    },
  });
  return rounds;
}

export async function pendingCoInvestorProofs() {
  return db.coInvestorOffer.findMany({
    where: { proofStatus: CoInvestorProofStatus.PENDING },
    orderBy: { submittedAt: "asc" },
    take: 50,
    select: {
      id: true,
      amountGBP: true,
      submittedAt: true,
      investor: { select: { name: true } },
      project: { select: { id: true, title: true } },
    },
  });
}

// ── What investors see ──────────────────────────────────────────────────

export type CoInvestorRoundView = {
  isLead: boolean;
  phase: "waiting_for_lead" | "open" | "funded" | "closed";
  closesAt: Date | null;
  /** Brief §7 live counts: how many offers are in. */
  offerCount: number;
  remainingGBP: bigint;
  minimumGBP: bigint;
  myOffer: {
    status: CoInvestorOfferStatus;
    amountGBP: bigint;
    shareBasisPoints: number;
    acceptedGBP: bigint | null;
    proofStatus: CoInvestorProofStatus;
    statusReason: string | null;
    /** How the offer was scored, once its round was decided. */
    result: Pick<ScoreResult, "rank" | "total" | "breakdown"> | null;
  } | null;
  /** For the Lead: accepted offers (no names; Lead and Co-Investors are anonymous to each other). */
  accepted: { amountGBP: bigint; shareBasisPoints: number }[];
};

/**
 * The round as an investor sees it; null when the project is not under the
 * Co-Investor rule. Offers are sealed: nobody sees another's figures, only
 * the count. The Lead sees what was accepted, without names (ADR-079).
 */
export async function coInvestorRoundForInvestor(
  viewer: Actor,
  projectId: string,
  now: Date = new Date(),
): Promise<CoInvestorRoundView | null> {
  if (viewer.role !== Role.INVESTOR) return null;
  const round = await currentCoInvestorRound(projectId, now);
  const stage = await stageOf(projectId, now);
  if (!stage) return null;
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { leadInvestorId: true },
  });
  const isLead = project?.leadInvestorId === viewer.profileId;
  const [offerCount, mine, acceptedRows] = await Promise.all([
    round
      ? db.coInvestorOffer.count({
          where: { roundId: round.id, status: CoInvestorOfferStatus.SUBMITTED },
        })
      : Promise.resolve(0),
    db.coInvestorOffer.findFirst({
      where: {
        projectId,
        investorId: viewer.profileId,
        status: { not: CoInvestorOfferStatus.WITHDRAWN },
      },
      orderBy: { submittedAt: "desc" },
      select: {
        roundId: true,
        status: true,
        amountGBP: true,
        shareBasisPoints: true,
        acceptedGBP: true,
        proofStatus: true,
        statusReason: true,
        id: true,
      },
    }),
    isLead
      ? db.coInvestorOffer.findMany({
          where: { projectId, status: CoInvestorOfferStatus.ACCEPTED },
          orderBy: { decidedAt: "asc" },
          select: { acceptedGBP: true, shareBasisPoints: true },
        })
      : Promise.resolve([]),
  ]);
  let result: Pick<ScoreResult, "rank" | "total" | "breakdown"> | null = null;
  if (mine && mine.status !== CoInvestorOfferStatus.SUBMITTED) {
    const decided = await db.coInvestorRound.findUnique({
      where: { id: mine.roundId },
      select: { scoringRunId: true },
    });
    if (decided?.scoringRunId) {
      const run = await db.scoringRun.findUnique({
        where: { id: decided.scoringRunId },
        select: { results: true },
      });
      const found = (
        Array.isArray(run?.results) ? (run!.results as ScoreResult[]) : []
      ).find((row) => row.id === mine.id);
      if (found)
        result = { rank: found.rank, total: found.total, breakdown: found.breakdown };
    }
  }
  const phase: CoInvestorRoundView["phase"] = round
    ? "open"
    : stage.remainingGBP <= ZERO
      ? "funded"
      : !stage.leadCommitted && stage.raising
        ? "waiting_for_lead"
        : "closed";
  return {
    isLead,
    phase,
    closesAt: round?.closesAt ?? null,
    offerCount,
    remainingGBP: stage.remainingGBP,
    minimumGBP: stage.minimumGBP,
    myOffer: mine
      ? {
          status: mine.status,
          amountGBP: mine.amountGBP,
          shareBasisPoints: mine.shareBasisPoints,
          acceptedGBP: mine.acceptedGBP,
          proofStatus: mine.proofStatus,
          statusReason: mine.statusReason,
          result,
        }
      : null,
    accepted: acceptedRows.map((row) => ({
      amountGBP: row.acceptedGBP ?? ZERO,
      shareBasisPoints: row.shareBasisPoints,
    })),
  };
}
