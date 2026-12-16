import "server-only";

import { db } from "@/lib/db";

import { COMPETITIONS, type CompetitionKind, type ScoreResult } from "./engine";
import { effectiveWinner } from "./runs";

/**
 * Every automatic result a member has had, in any competition (Brief v3.0
 * §7, §14; ADR-108): their own rank and breakdown, whether an Admin changed
 * the winner, and their appeal. Never another member's figures.
 */
export type MyScoredResult = {
  runId: string;
  competition: CompetitionKind;
  competitionLabel: string;
  decidedAt: Date;
  entries: number;
  result: ScoreResult;
  /** What each factor measures, by key, in plain words. */
  factorHelp: Record<string, string>;
  won: boolean;
  overridden: boolean;
  appeal: { status: string; decisionNote: string | null } | null;
};

export async function myScoredResults(
  profileId: string,
  take = 30,
): Promise<MyScoredResult[]> {
  // `results` is a JSON list of entries; `@>` finds the runs this member is in.
  const mine = JSON.stringify([{ ownerId: profileId }]);
  const ids = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM public.scoring_runs
    WHERE results @> ${mine}::jsonb
    ORDER BY "createdAt" DESC
    LIMIT ${take}
  `;
  if (ids.length === 0) return [];
  const runIds = ids.map((row) => row.id);
  const [runs, appeals] = await Promise.all([
    db.scoringRun.findMany({
      where: { id: { in: runIds } },
      orderBy: { createdAt: "desc" },
    }),
    db.scoringAppeal.findMany({
      where: { appellantId: profileId, runId: { in: runIds } },
      select: { runId: true, status: true, decisionNote: true },
    }),
  ]);
  const appealByRun = new Map(appeals.map((appeal) => [appeal.runId, appeal]));
  return runs.flatMap((run) => {
    const results = Array.isArray(run.results)
      ? (run.results as unknown as ScoreResult[])
      : [];
    const result = results.find((item) => item.ownerId === profileId);
    if (!result) return [];
    const kind = run.competition as CompetitionKind;
    const appeal = appealByRun.get(run.id);
    return [
      {
        runId: run.id,
        competition: kind,
        competitionLabel: COMPETITIONS[kind].label,
        decidedAt: run.createdAt,
        entries: results.length,
        result,
        factorHelp: Object.fromEntries(
          COMPETITIONS[kind].factors.map((factor) => [factor.key, factor.explain]),
        ),
        won: effectiveWinner(run) === result.id,
        overridden: run.overriddenAt !== null,
        appeal: appeal
          ? { status: appeal.status, decisionNote: appeal.decisionNote }
          : null,
      },
    ];
  });
}
