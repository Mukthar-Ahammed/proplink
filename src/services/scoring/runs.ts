import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { AdminPermission, ScoringAppealStatus } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";

import {
  scoreCompetition,
  type CompetitionKind,
  type ScoreEntry,
  type ScoreOutcome,
  type ScoreResult,
} from "./engine";
import {
  getPlatformSettings,
  getPlatformSettingsAt,
  type AdminActor,
} from "./platformSettings";

/**
 * Stored scoring runs (Developer Brief v3.0 §7; ADR-091): "automatic
 * decisions must be explainable, logged, and open to Admin override and
 * appeal". Each run keeps its inputs, the weights in force and the ranked
 * result. An Admin may override the winner once, with a reason. A member may
 * appeal their own result once per run.
 */

type Result<T = object> =
  ({ ok: true } & T) | { ok: false; error: string; status: number };
const bad = (error: string, status = 400) => ({ ok: false as const, error, status });

export type RunInput = {
  competition: CompetitionKind;
  /** The listing or project the competition is for. */
  contextId: string;
  entries: ScoreEntry[];
  /** The settings version the competition opened with; default: current. */
  settingsVersion?: number;
};

/** Scores a competition with the weights it opened with and stores the run. */
export async function runCompetition(
  input: RunInput,
): Promise<Result<{ runId: string; outcome: ScoreOutcome }>> {
  const versioned =
    input.settingsVersion === undefined
      ? await getPlatformSettings()
      : await getPlatformSettingsAt(input.settingsVersion);
  if (!versioned) return bad("Those settings no longer exist", 409);

  let outcome: ScoreOutcome;
  try {
    outcome = scoreCompetition(
      input.competition,
      versioned.settings.weights[input.competition],
      input.entries,
    );
  } catch (error) {
    return bad(
      error instanceof Error ? error.message : "The entries could not be scored",
    );
  }

  const runId = randomUUID();
  await db.scoringRun.create({
    data: {
      id: runId,
      competition: input.competition,
      contextId: input.contextId,
      settingsVersion: versioned.version,
      weights: outcome.weights as Prisma.InputJsonValue,
      entries: input.entries as unknown as Prisma.InputJsonValue,
      results: outcome.results as unknown as Prisma.InputJsonValue,
      winnerEntryId: outcome.winnerId,
    },
  });
  return { ok: true, runId, outcome };
}

const storedResults = (value: unknown): ScoreResult[] =>
  Array.isArray(value) ? (value as ScoreResult[]) : [];

/** The winner that counts: the Admin's override if there is one. */
export function effectiveWinner(run: {
  winnerEntryId: string | null;
  overrideWinnerEntryId: string | null;
}): string | null {
  return run.overrideWinnerEntryId ?? run.winnerEntryId;
}

const overrideSchema = z
  .object({
    winnerEntryId: z.string().trim().min(1).max(200),
    reason: z
      .string()
      .trim()
      .min(10, "Give a reason of at least 10 characters")
      .max(2000),
  })
  .strict();

/**
 * An Admin replaces the automatic winner (Brief §7, §14: human review of
 * automated decisions). Once per run; the original result stays on record.
 */
export async function overrideRun(
  admin: AdminActor,
  runId: string,
  raw: unknown,
): Promise<Result> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.PROJECT_OVERSIGHT))) {
    return bad("You need the project oversight permission", 403);
  }
  const parsed = overrideSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check the override");
  const run = await db.scoringRun.findUnique({ where: { id: runId } });
  if (!run) return bad("Scoring run not found", 404);
  if (run.overriddenAt) return bad("This result has already been overridden", 409);
  const { winnerEntryId, reason } = parsed.data;
  if (!storedResults(run.results).some((result) => result.id === winnerEntryId)) {
    return bad("That entry was not part of this competition");
  }
  if (winnerEntryId === run.winnerEntryId) return bad("That entry already won");

  // The WHERE clause makes two Admins overriding at once safe: one wins.
  const updated = await db.scoringRun.updateMany({
    where: { id: runId, overriddenAt: null },
    data: {
      overrideWinnerEntryId: winnerEntryId,
      overrideReason: reason,
      overriddenBy: admin.profileId,
      overriddenAt: new Date(),
    },
  });
  if (updated.count !== 1) return bad("This result has already been overridden", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SCORING_RUN_OVERRIDDEN",
    entity: "ScoringRun",
    entityId: runId,
    meta: { from: run.winnerEntryId, to: winnerEntryId, reason },
  });
  return { ok: true };
}

export type OwnResult = {
  runId: string;
  competition: CompetitionKind;
  entries: number;
  weights: Record<string, number>;
  result: ScoreResult;
  won: boolean;
  overridden: boolean;
};

/**
 * What a member may see of a run: their own rank and breakdown, how many
 * entries there were and the weights used. Never another member's figures
 * (sealed proposals, Brief §4 step 7).
 */
export async function explainOwnResult(
  profileId: string,
  runId: string,
): Promise<OwnResult | null> {
  const run = await db.scoringRun.findUnique({ where: { id: runId } });
  if (!run) return null;
  const results = storedResults(run.results);
  const result = results.find((item) => item.ownerId === profileId);
  if (!result) return null;
  return {
    runId: run.id,
    competition: run.competition,
    entries: results.length,
    weights: run.weights as Record<string, number>,
    result,
    won: effectiveWinner(run) === result.id,
    overridden: run.overriddenAt !== null,
  };
}

const appealSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(20, "Explain your appeal in at least 20 characters")
      .max(4000),
  })
  .strict();

/** A member appeals their own result; one appeal per member per run. */
export async function fileAppeal(
  profileId: string,
  runId: string,
  raw: unknown,
): Promise<Result<{ appealId: string }>> {
  const parsed = appealSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check your appeal");
  const own = await explainOwnResult(profileId, runId);
  if (!own) return bad("You did not take part in this competition", 403);
  const appealId = randomUUID();
  try {
    await db.scoringAppeal.create({
      data: {
        id: appealId,
        runId,
        appellantId: profileId,
        entryId: own.result.id,
        reason: parsed.data.reason,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return bad("You have already appealed this result", 409);
    }
    throw error;
  }
  return { ok: true, appealId };
}

const decisionSchema = z
  .object({
    uphold: z.boolean(),
    note: z.string().trim().min(10, "Give a note of at least 10 characters").max(2000),
  })
  .strict();

/**
 * An Admin decides an appeal. Upholding records the decision only; changing
 * the winner is a separate, deliberate `overrideRun`.
 */
export async function decideAppeal(
  admin: AdminActor,
  appealId: string,
  raw: unknown,
): Promise<Result> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.PROJECT_OVERSIGHT))) {
    return bad("You need the project oversight permission", 403);
  }
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check the decision");
  const status = parsed.data.uphold
    ? ScoringAppealStatus.UPHELD
    : ScoringAppealStatus.REJECTED;
  const updated = await db.scoringAppeal.updateMany({
    where: { id: appealId, status: ScoringAppealStatus.OPEN },
    data: {
      status,
      decidedBy: admin.profileId,
      decidedAt: new Date(),
      decisionNote: parsed.data.note,
    },
  });
  if (updated.count !== 1) return bad("Appeal not found or already decided", 404);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SCORING_APPEAL_DECIDED",
    entity: "ScoringAppeal",
    entityId: appealId,
    meta: { status, note: parsed.data.note },
  });
  return { ok: true };
}

export async function listOpenAppeals(take = 50) {
  return db.scoringAppeal.findMany({
    where: { status: ScoringAppealStatus.OPEN },
    orderBy: { createdAt: "asc" },
    take,
    include: { run: { select: { competition: true, contextId: true, createdAt: true } } },
  });
}
