import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { sendSolicitorSupportReplyEmail } from "@/services/email/mailer";
import { notifyProfile } from "@/services/projects/common";

import type { AdminActor, SolicitorActor } from "./membership";

/**
 * Brief v3.0 §2, §6 (ADR-095): an applicant's support chat with the PropLink
 * team, free of the subscription rule. One conversation per application;
 * any Admin with the solicitor management permission answers for PropLink.
 * Text only (documents go through the uploader); never edited or deleted.
 * Email says only that there is a reply, with a link, never the text.
 */

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });
type Result = { ok: true } | { ok: false; error: string; status: number };

export const MAX_SUPPORT_MESSAGE = 4000;
const bodySchema = z
  .string()
  .transform((v) =>
    v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim(),
  )
  .pipe(
    z
      .string()
      .min(1, "Write a message")
      .max(MAX_SUPPORT_MESSAGE, "That message is too long"),
  );

const limits = (profileId: string): LimitSpec[] => [
  { kind: "user", identifier: profileId, windowSeconds: 60, limit: 10 },
  { kind: "user", identifier: profileId, windowSeconds: 3600, limit: 60 },
];

const select = {
  id: true,
  fromAdmin: true,
  body: true,
  createdAt: true,
  readAt: true,
} as const;

export type SupportMessage = {
  id: string;
  fromAdmin: boolean;
  body: string;
  createdAt: Date;
  readAt: Date | null;
};

// ── The applicant ────────────────────────────────────────────────────

async function myApplicationId(actor: SolicitorActor): Promise<string | null> {
  if (actor.role !== Role.SOLICITOR) return null;
  const application = await db.solicitorApplication.findUnique({
    where: { profileId: actor.profileId },
    select: { id: true },
  });
  return application?.id ?? null;
}

/** The applicant's conversation; PropLink's messages are marked read. */
export async function mySupportMessages(
  actor: SolicitorActor,
): Promise<SupportMessage[]> {
  const applicationId = await myApplicationId(actor);
  if (!applicationId) return [];
  await db.solicitorSupportMessage.updateMany({
    where: { applicationId, fromAdmin: true, readAt: null },
    data: { readAt: new Date() },
  });
  return db.solicitorSupportMessage.findMany({
    where: { applicationId },
    orderBy: { createdAt: "asc" },
    select,
    take: 500,
  });
}

export async function sendMySupportMessage(
  actor: SolicitorActor,
  raw: unknown,
): Promise<Result> {
  const body = bodySchema.safeParse(raw);
  if (!body.success) return bad(body.error.issues[0]?.message ?? "Write a message");
  const applicationId = await myApplicationId(actor);
  if (!applicationId) return bad("Open your application first", 404);
  if (!(await consumeRateLimits("solicitor_support", limits(actor.profileId)))) {
    return bad("Too many messages; wait a minute", 429);
  }
  await db.solicitorSupportMessage.create({
    data: {
      id: randomUUID(),
      applicationId,
      authorId: actor.profileId,
      fromAdmin: false,
      body: body.data,
    },
  });
  return { ok: true };
}

// ── The Admin ────────────────────────────────────────────────────────

/** The conversation for an application; the applicant's messages are marked read. */
export async function supportMessagesForAdmin(
  applicationId: string,
): Promise<SupportMessage[]> {
  if (!z.uuid().safeParse(applicationId).success) return [];
  await db.solicitorSupportMessage.updateMany({
    where: { applicationId, fromAdmin: false, readAt: null },
    data: { readAt: new Date() },
  });
  return db.solicitorSupportMessage.findMany({
    where: { applicationId },
    orderBy: { createdAt: "asc" },
    select,
    take: 500,
  });
}

export async function sendAdminSupportMessage(
  admin: AdminActor,
  applicationId: string,
  raw: unknown,
): Promise<Result> {
  const body = bodySchema.safeParse(raw);
  if (!body.success) return bad(body.error.issues[0]?.message ?? "Write a message");
  if (!z.uuid().safeParse(applicationId).success)
    return bad("Application not found", 404);
  const application = await db.solicitorApplication.findUnique({
    where: { id: applicationId },
    select: { profileId: true },
  });
  if (!application) return bad("Application not found", 404);
  if (!(await consumeRateLimits("solicitor_support_admin", limits(admin.profileId)))) {
    return bad("Too many messages; wait a minute", 429);
  }
  const id = randomUUID();
  await db.solicitorSupportMessage.create({
    data: {
      id,
      applicationId,
      authorId: admin.profileId,
      fromAdmin: true,
      body: body.data,
    },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_SUPPORT_REPLIED",
    entity: "SolicitorApplication",
    entityId: applicationId,
    meta: { messageId: id },
  });
  await notifyProfile(application.profileId, "solicitor.support", (to) =>
    sendSolicitorSupportReplyEmail({ to }),
  );
  return { ok: true };
}

/** Unread applicant messages per application, for the Admin queue. */
export async function unreadSupportCounts(): Promise<Map<string, number>> {
  const rows = await db.solicitorSupportMessage.groupBy({
    by: ["applicationId"],
    where: { fromAdmin: false, readAt: null },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.applicationId, r._count._all]));
}
