import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { ReportFileKind } from "@/generated/prisma/enums";
import { getServerEnv } from "@/env";
import { db } from "@/lib/db";
import { decodePng, encodePng, watermarkIllustrative } from "@/lib/png";
import { writeAudit } from "@/services/admin/audit";
import { reserveAiBudget, settleAiBudget } from "@/services/ai/budget";
import { AiUnavailableError, getAiProvider } from "@/services/ai";
import { cleanInputField } from "@/services/ai/listingAssistant";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { containsAddressDetails } from "@/services/landlord/autofill";
import type { ServiceResult } from "@/services/landlord/listings";
import type { AgentActor } from "@/services/landlord/marketplace";
import { guard } from "@/services/landlord/propertyReports";
import {
  createDownloadLink,
  createGrantedDownloadLink,
  readGrantedFileBytes,
  uploadFile,
} from "@/services/uploads/pipeline";

/**
 * Before/after pictures on an Agent's property report (ADR-111; Brief v3.0
 * §4 step 5, V3-2 task 8). Optional for the Agent. The Agent picks one of
 * their report photos and describes the planned works in a few words; the
 * AI service returns an "after" picture, which is watermarked
 * "ILLUSTRATIVE ONLY - AI-GENERATED" in its pixels before it is stored, so
 * the label survives a download or a screenshot. Every picture spends from
 * the daily AI budget; a report holds at most MAX_ILLUSTRATIONS.
 */

export const FEATURE = "report_illustration";
export const MAX_ILLUSTRATIONS = 6;
export const BRIEF_MAX = 200;
/** Budget units reserved per picture before the call; settled to the real cost. */
export const ILLUSTRATION_RESERVE = 5000;
export const ILLUSTRATIVE_LABEL =
  "Illustrative only: an AI-generated picture of how this could look after the works. It is not the property today and not a promise.";

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });

export function illustrationLimits(profileId: string): LimitSpec[] {
  return [{ kind: "user", identifier: profileId, windowSeconds: 3600, limit: 10 }];
}

/** Whether the configured AI service can draw pictures at all. */
export function illustrationsAvailable(): boolean {
  try {
    return typeof getAiProvider()?.illustrateRenovation === "function";
  } catch {
    return false;
  }
}

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export async function createIllustration(
  agent: AgentActor,
  listingId: string,
  beforeFileId: string,
  rawBrief: unknown,
): Promise<ServiceResult<{ id: string }>> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  const brief = cleanInputField(rawBrief, BRIEF_MAX);
  if (containsAddressDetails(brief, { addressLine1: access.listing.addressLine1 })) {
    return bad("Leave the street and full postcode out of the description.");
  }
  if (!z.uuid().safeParse(beforeFileId).success)
    return bad("Choose one of your photos", 404);
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId: agent.profileId } },
    select: {
      id: true,
      files: {
        where: { fileId: beforeFileId, kind: ReportFileKind.PHOTO },
        select: { fileId: true },
      },
      _count: { select: { illustrations: true } },
    },
  });
  if (!report || report.files.length === 0) return bad("Choose one of your photos", 404);
  if (report._count.illustrations >= MAX_ILLUSTRATIONS) {
    return bad(
      `Up to ${MAX_ILLUSTRATIONS} illustrative pictures per report. Remove one first.`,
      409,
    );
  }
  // The photo must not itself be an AI picture.
  const isAfter = await db.agentReportIllustration.count({
    where: { afterFileId: beforeFileId },
  });
  if (isAfter > 0) return bad("Choose one of your own photos", 400);

  let provider;
  try {
    provider = getAiProvider();
  } catch {
    provider = null;
  }
  if (!provider?.illustrateRenovation) {
    return bad("Illustrative pictures are not available yet.", 503);
  }
  if (
    !(await consumeRateLimits(
      "ai_report_illustration",
      illustrationLimits(agent.profileId),
    ))
  ) {
    return bad("You have made 10 pictures this hour. Try again later.", 429);
  }

  const source = await db.uploadedFile.findUnique({
    where: { id: beforeFileId },
    select: { detectedType: true, ownerId: true },
  });
  const photoType = PHOTO_TYPES.find((t) => t === source?.detectedType);
  const photo = photoType ? await readGrantedFileBytes(beforeFileId) : null;
  if (!photo || !photoType || source?.ownerId !== agent.profileId) {
    return bad("Choose one of your photos", 404);
  }

  const env = getServerEnv();
  const reservation = await reserveAiBudget(
    {
      profileId: agent.profileId,
      feature: FEATURE,
      provider: provider.name,
      model: provider.model,
      reservedTokens: ILLUSTRATION_RESERVE,
    },
    {
      perUserDaily: env.AI_DAILY_TOKEN_BUDGET_PER_USER,
      globalDaily: env.AI_GLOBAL_DAILY_BUDGET,
    },
  );
  const log = (fields: Record<string, unknown>) =>
    console.info(JSON.stringify({ event: "ai.usage", feature: FEATURE, ...fields }));
  if (!reservation.ok) {
    log({ outcome: "budget_exhausted", scope: reservation.scope });
    return bad(
      reservation.scope === "user"
        ? "You have reached today's AI limit. Try again tomorrow."
        : "The picture service is busy today. Try again tomorrow.",
      429,
    );
  }

  let png: Uint8Array;
  let model: string;
  try {
    const result = await provider.illustrateRenovation({
      photo: photo.bytes,
      photoType,
      brief,
    });
    await settleAiBudget(reservation.id, {
      status: "COMPLETED",
      usage: result.usage,
      model: result.model,
    });
    log({ outcome: "ok", provider: provider.name, model: result.model, ...result.usage });
    png = result.png;
    model = result.model.slice(0, 80);
  } catch (error) {
    const usage = error instanceof AiUnavailableError ? error.usage : undefined;
    await settleAiBudget(reservation.id, { status: "FAILED", usage });
    log({
      outcome: error instanceof AiUnavailableError ? error.reason : "provider_error",
      provider: provider.name,
    });
    return bad("The picture could not be made just now. Please try again later.", 502);
  }

  // Decode and re-encode: what is stored is our own PNG, watermarked, with no
  // metadata from the provider.
  const image = decodePng(png);
  if (!image) {
    log({ outcome: "invalid_image", provider: provider.name, model });
    return bad("The picture could not be made just now. Please try again later.", 502);
  }
  const stamped = encodePng(watermarkIllustrative(image));
  const stored = await uploadFile(
    { profileId: agent.profileId, legacyUserId: agent.legacyUserId },
    {
      bytes: stamped,
      declaredType: "image/png",
      originalName: "illustrative-after.png",
      purpose: "document",
    },
  );
  if (!stored.ok) return bad(stored.error, stored.status);

  const id = randomUUID();
  await db.agentReportIllustration.create({
    data: {
      id,
      reportId: report.id,
      beforeFileId,
      afterFileId: stored.fileId,
      brief: brief || null,
      provider: provider.name,
      model,
    },
  });
  await writeAudit({
    actorUserId: agent.legacyUserId,
    action: "AGENT_REPORT_ILLUSTRATION_CREATED",
    entity: "AgentPropertyReport",
    entityId: report.id,
    meta: { listingId, illustrationId: id, provider: provider.name, model },
  });
  return { ok: true, data: { id } };
}

/** Takes a picture off the working copy. Submitted versions keep their own copy. */
export async function removeIllustration(
  agent: AgentActor,
  listingId: string,
  illustrationId: string,
): Promise<ServiceResult> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  if (!z.uuid().safeParse(illustrationId).success) return bad("Picture not found", 404);
  const removed = await db.agentReportIllustration.deleteMany({
    where: { id: illustrationId, report: { listingId, agentId: agent.profileId } },
  });
  return removed.count === 1 ? { ok: true } : bad("Picture not found", 404);
}

/** The Agent's own pictures on the working copy, with links for the Agent. */
export async function agentIllustrations(agent: AgentActor, reportId: string) {
  const rows = await db.agentReportIllustration.findMany({
    where: { reportId, report: { agentId: agent.profileId } },
    orderBy: { createdAt: "asc" },
  });
  return Promise.all(
    rows.map(async (row) => {
      const [before, after] = await Promise.all(
        [row.beforeFileId, row.afterFileId].map((fileId) =>
          createDownloadLink({ profileId: agent.profileId, role: agent.role }, fileId, {
            inline: true,
          }),
        ),
      );
      return {
        id: row.id,
        brief: row.brief,
        beforeUrl: before.ok ? before.url : null,
        afterUrl: after.ok ? after.url : null,
      };
    }),
  );
}

/** What a submitted version stores. */
export type SnapshotIllustration = {
  beforeFileId: string;
  afterFileId: string;
  brief: string | null;
};

export async function illustrationsForSnapshot(
  reportId: string,
): Promise<SnapshotIllustration[]> {
  const rows = await db.agentReportIllustration.findMany({
    where: { reportId },
    orderBy: { createdAt: "asc" },
    select: { beforeFileId: true, afterFileId: true, brief: true },
  });
  return rows;
}

export type SignedIllustration = {
  beforeUrl: string;
  afterUrl: string;
  brief: string | null;
};

/** Links for a viewer the caller has already allowed to read the version. */
export async function signIllustrations(
  viewerId: string,
  rows: SnapshotIllustration[] | undefined,
): Promise<SignedIllustration[]> {
  const signed = await Promise.all(
    (rows ?? []).map(async (row) => {
      const [before, after] = await Promise.all([
        createGrantedDownloadLink(viewerId, row.beforeFileId, { inline: true }),
        createGrantedDownloadLink(viewerId, row.afterFileId, { inline: true }),
      ]);
      return before.ok && after.ok
        ? [{ beforeUrl: before.url, afterUrl: after.url, brief: row.brief }]
        : [];
    }),
  );
  return signed.flat();
}
