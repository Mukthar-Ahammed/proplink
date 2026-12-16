import "server-only";

import { CaseOutcome, CaseSubjectType } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { getPlatformSettings } from "@/services/scoring/platformSettings";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";

/**
 * Upheld complaints (ADR-104; Brief §7). A case about a member (a USER case)
 * resolved as UPHELD counts against them for the "complaints.penaltyDays"
 * setting: they rank behind every clean entry in a competition and lose Top
 * Rated. Reopening the case clears the outcome, and with it the penalty.
 */

const DAY_MS = 86_400_000;

export async function complaintPenaltyDays(): Promise<number> {
  const current = await getPlatformSettings().catch(() => null);
  return (current?.settings ?? DEFAULT_PLATFORM_SETTINGS).complaints.penaltyDays;
}

/** The profiles among `ids` with an upheld complaint inside the window. */
export async function penalisedProfiles(
  ids: readonly string[],
  now: Date = new Date(),
  penaltyDays?: number,
): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const days = penaltyDays ?? (await complaintPenaltyDays());
  const rows = await db.case.findMany({
    where: {
      subjectType: CaseSubjectType.USER,
      subjectId: { in: unique },
      outcome: CaseOutcome.UPHELD,
      resolvedAt: { gte: new Date(now.getTime() - days * DAY_MS) },
    },
    select: { subjectId: true },
  });
  return new Set(rows.map((row) => row.subjectId));
}

/**
 * Marks each scoring entry whose owner has an upheld complaint (Brief §7):
 * the engine ranks them behind every clean entry. Used by all four
 * competitions just before scoring.
 */
export async function applyPenalties<T extends { ownerId?: string; penalised?: boolean }>(
  entries: T[],
  now: Date = new Date(),
): Promise<T[]> {
  const owners = entries.flatMap((entry) => (entry.ownerId ? [entry.ownerId] : []));
  const penalised = await penalisedProfiles(owners, now);
  if (penalised.size === 0) return entries;
  return entries.map((entry) =>
    entry.ownerId && penalised.has(entry.ownerId) ? { ...entry, penalised: true } : entry,
  );
}
