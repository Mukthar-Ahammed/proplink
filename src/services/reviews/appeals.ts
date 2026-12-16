import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  AdminPermission,
  ReviewAppealStatus,
  ReviewStatus,
  Role,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import { sanitizeAnnouncementText } from "@/services/announcements/announcements";
import { bad, databaseRule, type Actor } from "@/services/projects/common";

/**
 * One appeal per review (ADR-104; Brief §10, proposal "one appeal per
 * review"). The member a published review is about can ask for it to be
 * taken down; the author of a rejected review can ask for it to be
 * published. A review moderator decides once, with a note:
 *   upheld   → a published review is hidden, a rejected one is published;
 *   dismissed → nothing changes.
 * The database checks who may appeal and who decides.
 */

type Result<T = void> =
  | ({ ok: true } & (T extends void ? object : { data: T }))
  | { ok: false; error: string; status: number };

const uuid = z.uuid();
const text = (min: number, max: number, label: string) =>
  z
    .string()
    .transform((value) => sanitizeAnnouncementText(value).trim())
    .pipe(
      z
        .string()
        .min(min, `${label}: at least ${min} characters`)
        .max(max, `${label}: at most ${max} characters`),
    );
const reasonSchema = text(10, 2000, "Reason");
const noteSchema = text(3, 1000, "Note");

export async function fileReviewAppeal(
  actor: Actor,
  reviewId: string,
  rawReason: unknown,
): Promise<Result<{ id: string }>> {
  if (!uuid.safeParse(reviewId).success) return bad("Review not found", 404);
  const reason = reasonSchema.safeParse(rawReason);
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Check the reason");
  const review = await db.review.findUnique({
    where: { id: reviewId },
    select: {
      reviewerId: true,
      subjectId: true,
      status: true,
      appeal: { select: { id: true } },
    },
  });
  if (!review) return bad("Review not found", 404);
  if (review.appeal) return bad("This review has already been appealed", 409);
  const allowed =
    (review.status === ReviewStatus.PUBLISHED && review.subjectId === actor.profileId) ||
    (review.status === ReviewStatus.REJECTED && review.reviewerId === actor.profileId);
  if (!allowed) return bad("You cannot appeal this review", 403);
  const id = randomUUID();
  try {
    await db.reviewAppeal.create({
      data: { id, reviewId, appellantId: actor.profileId, reason: reason.data },
    });
  } catch (error) {
    const rule = databaseRule(error);
    if (rule?.code === "23505") return bad("This review has already been appealed", 409);
    if (rule) return bad("You cannot appeal this review", 403);
    throw error;
  }
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "review.appealed",
    entity: "Review",
    entityId: reviewId,
  });
  return { ok: true, data: { id } };
}

async function moderator(admin: Actor): Promise<boolean> {
  return (
    admin.role === Role.ADMIN &&
    (await hasAdminPermission(admin.profileId, AdminPermission.REVIEW_MODERATION))
  );
}

export async function decideReviewAppeal(
  admin: Actor,
  appealId: string,
  uphold: boolean,
  rawNote: unknown,
): Promise<Result> {
  if (!(await moderator(admin))) return bad("Review moderation permission required", 403);
  if (!uuid.safeParse(appealId).success) return bad("Appeal not found", 404);
  const note = noteSchema.safeParse(rawNote);
  if (!note.success) return bad(note.error.issues[0]?.message ?? "Add a note");
  const now = new Date();
  try {
    const outcome = await db.$transaction(async (tx) => {
      const appeal = await tx.reviewAppeal.findUnique({
        where: { id: appealId },
        select: {
          status: true,
          reviewId: true,
          appellantId: true,
          review: { select: { status: true, subjectId: true, reviewerId: true } },
        },
      });
      if (!appeal) return "missing" as const;
      const changed = await tx.reviewAppeal.updateMany({
        where: { id: appealId, status: ReviewAppealStatus.OPEN },
        data: {
          status: uphold ? ReviewAppealStatus.UPHELD : ReviewAppealStatus.DISMISSED,
          decidedBy: admin.profileId,
          decidedAt: now,
          decisionNote: note.data,
        },
      });
      if (changed.count === 0) return "decided" as const;
      if (uphold) {
        const from = appeal.review.status;
        const to =
          from === ReviewStatus.PUBLISHED ? ReviewStatus.HIDDEN : ReviewStatus.PUBLISHED;
        const moved = await tx.review.updateMany({
          where: { id: appeal.reviewId, status: from },
          data: {
            status: to,
            moderatedBy: admin.profileId,
            moderatedAt: now,
            moderationNote: `Appeal upheld: ${note.data}`.slice(0, 500),
          },
        });
        if (moved.count === 0) throw new Error("review moved during the appeal");
      }
      return "ok" as const;
    });
    if (outcome === "missing") return bad("Appeal not found", 404);
    if (outcome === "decided") return bad("This appeal has already been decided", 409);
  } catch (error) {
    const rule = databaseRule(error);
    if (rule) return bad(rule.message || "Refused", 409);
    if (error instanceof Error && error.message === "review moved during the appeal") {
      return bad("The review changed meanwhile; reload and try again", 409);
    }
    throw error;
  }
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: uphold ? "review.appeal_upheld" : "review.appeal_dismissed",
    entity: "ReviewAppeal",
    entityId: appealId,
  });
  return { ok: true };
}

/** Admin queue: open appeals, oldest first. */
export async function openReviewAppeals(admin: Actor) {
  if (!(await moderator(admin))) return [];
  return db.reviewAppeal.findMany({
    where: { status: ReviewAppealStatus.OPEN },
    select: {
      id: true,
      reason: true,
      createdAt: true,
      appellantId: true,
      appellant: { select: { name: true } },
      review: {
        select: {
          id: true,
          rating: true,
          body: true,
          status: true,
          reviewerId: true,
          subjectId: true,
          moderationNote: true,
          aiSummary: true,
          aiAbuse: true,
          aiSuggestedRating: true,
          reviewer: { select: { name: true } },
          subject: { select: { name: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
}

/** The appeals the actor can see for their own reviews (by review id). */
export async function myAppeals(actor: Actor) {
  const rows = await db.reviewAppeal.findMany({
    where: { appellantId: actor.profileId },
    select: { reviewId: true, status: true, decisionNote: true },
  });
  return new Map(rows.map((row) => [row.reviewId, row]));
}
