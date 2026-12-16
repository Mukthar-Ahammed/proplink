import "server-only";

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ProjectSolicitorStatus, Role } from "@/generated/prisma/enums";
import { getServerEnv } from "@/env";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import {
  appOrigin,
  consumeRateLimits,
  type LimitSpec,
} from "@/services/auth/supabaseAuthService";
import { isMockMailer, sendSolicitorNominationEmail } from "@/services/email/mailer";
import type { ServiceResult } from "@/services/landlord/listings";
import { bad, databaseRule, type Actor } from "@/services/projects/common";
import { openChoice } from "@/services/projects/solicitorSelection";
import { inviteSolicitor, SOLICITOR_INVITE_TTL_MS } from "@/services/projects/solicitors";

/**
 * The appointed firm names its own Solicitor (ADR-090, extends ADR-086).
 *
 * The Admin appoints an approved firm to a project, following the Lead
 * Investor's choice or giving a recorded reason (ADR-086 S3). The firm's
 * contact email on the panel gets a single-use, expiring link (the
 * Agent-invite pattern, ADR-023: 256-bit token in the URL fragment, only
 * its SHA-256 stored, constant-time comparison). Whoever reads that inbox
 * enters the fee earner's name and work email; PropLink then sends the
 * normal Solicitor invitation, or an in-app instruction when that person
 * already has a Solicitor account (inviteSolicitor, ADR-047/ADR-086 S2).
 * The link creates no account and gives no access to the project. One open
 * request per project; while it is open, nobody else can be appointed.
 * Every step is audited.
 */

export const NOMINATION_MESSAGES = {
  invalid: "This link is not valid. Check you used the full link from the email.",
  expired: "This link has expired. Ask PropLink to send a new one.",
  used: "Your firm has already named a solicitor for this project. Contact PropLink to change it.",
  withdrawn:
    "PropLink has withdrawn this request. Contact PropLink if you think this is a mistake.",
  firm: "Your firm's PropLink approval is on hold, so a solicitor can't be named now. Contact PropLink.",
  limited: "Too many attempts. Please wait a few minutes and try again.",
  unavailable:
    "PropLink can't take this answer right now. Please contact PropLink so they can check the appointment.",
} as const;
export type NominationProblem = keyof typeof NOMINATION_MESSAGES;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function nominationUrl(token: string): string {
  return `${appOrigin()}/invite/firm#token=${token}`;
}

const cleanText = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const requestSchema = z.object({
  firmId: z.uuid("Choose an approved firm"),
  overrideReason: z
    .string()
    .optional()
    .transform((value) => cleanText(value ?? ""))
    .pipe(
      z.union([
        z.literal(""),
        z.string().min(3, "Give a short reason").max(500, "Keep it under 500 characters"),
      ]),
    )
    .transform((value) => value || null),
});

const reasonSchema = z
  .string()
  .transform(cleanText)
  .pipe(
    z.string().min(3, "Give a short reason").max(500, "Keep it under 500 characters"),
  );

export type NominationRequestResult = ServiceResult<{
  nominationId: string;
  emailed: boolean;
  sentTo: string;
  /** Development only (mock mailer, not production): the link to hand over. */
  devNominationUrl?: string;
}>;

async function sendLink(params: {
  nominationId: string;
  to: string;
  firmName: string;
  projectTitle: string;
  token: string;
  expiresAt: Date;
}) {
  const url = nominationUrl(params.token);
  let emailed = true;
  try {
    await sendSolicitorNominationEmail({
      to: params.to,
      firmName: params.firmName,
      projectTitle: params.projectTitle,
      nominationUrl: url,
      expiresAt: params.expiresAt,
    });
  } catch {
    emailed = false;
  }
  const revealLink = isMockMailer() && getServerEnv().ALLOW_MOCKS;
  return {
    nominationId: params.nominationId,
    emailed,
    sentTo: params.to,
    ...(revealLink ? { devNominationUrl: url } : {}),
  };
}

/**
 * Admin appoints an approved firm and asks it to name the Solicitor. The
 * firm needs a contact email on the panel; the project must be live and
 * have no Solicitor (invited or active) yet.
 */
export async function requestFirmNomination(
  admin: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<NominationRequestResult> {
  if (admin.role !== Role.ADMIN) return bad("Admin only", 403);
  if (!z.uuid().safeParse(projectId).success) return bad("Project not found", 404);
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the details");
  const { firmId, overrideReason } = parsed.data;

  // ADR-086 S3: the Lead Investor's open choice of this firm, with no
  // conflict raised by the Agent; otherwise the Admin records why.
  const choice = await openChoice(projectId);
  const followsChoice =
    choice !== null && choice.firmId === firmId && choice.agentResponse !== "CONFLICT";
  if (!followsChoice && !overrideReason) {
    return bad(
      choice === null
        ? "The Lead Investor has not chosen a firm yet. Wait for their choice, or give a reason to appoint directly."
        : choice.firmId !== firmId
          ? "This is not the firm the Lead Investor chose. Give a reason to appoint it instead."
          : "The Agent raised a conflict about this firm. Reject the choice, or give a reason to appoint anyway.",
      409,
    );
  }

  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { name: true, status: true, contactEmail: true },
  });
  if (firm?.status !== "APPROVED") {
    return bad("Choose a firm that is approved on the Solicitor panel", 409);
  }
  if (!firm.contactEmail) {
    return bad(
      "This firm has no contact email on the Solicitor panel. Add one first, or invite a named Solicitor instead.",
      409,
    );
  }
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { title: true },
  });
  if (!project) return bad("Project not found", 404);
  const current = await db.projectSolicitor.findFirst({
    where: {
      projectId,
      status: { in: [ProjectSolicitorStatus.INVITED, ProjectSolicitorStatus.ACTIVE] },
    },
    select: { id: true },
  });
  if (current) {
    return bad("This project already has a Solicitor (or a pending invitation)", 409);
  }

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SOLICITOR_INVITE_TTL_MS);
  const nominationId = randomUUID();
  try {
    await db.solicitorNomination.create({
      data: {
        id: nominationId,
        projectId,
        firmId,
        sentTo: firm.contactEmail,
        tokenHash: sha256(token),
        expiresAt,
        requestedBy: admin.profileId,
        appointedDirectlyReason: followsChoice ? null : overrideReason,
      },
    });
  } catch (error) {
    const rule = databaseRule(error);
    if (rule?.code === "23505") {
      return bad("This project's firm has already been asked to name a Solicitor", 409);
    }
    if (rule && /approved firm/.test(rule.message)) {
      return bad("Choose a firm that is approved on the Solicitor panel", 409);
    }
    if (rule) return bad("Solicitors are appointed to live projects only", 409);
    throw error;
  }
  const sent = await sendLink({
    nominationId,
    to: firm.contactEmail,
    firmName: firm.name,
    projectTitle: project.title,
    token,
    expiresAt,
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "PROJECT_SOLICITOR_FIRM_ASKED",
    entity: "InvestorProject",
    entityId: projectId,
    meta: {
      nominationId,
      firmId,
      firm: firm.name,
      emailed: sent.emailed,
      ...(choice ? { selectionId: choice.id, followsChoice } : {}),
      ...(followsChoice ? {} : { appointedDirectlyReason: overrideReason }),
    },
  });
  return { ok: true, data: sent };
}

/**
 * Re-sends an open request with a fresh link (the old one stops working)
 * and a new 7 days, to the firm's current contact email.
 */
export async function resendFirmNomination(
  admin: Actor,
  nominationId: string,
  now: Date = new Date(),
): Promise<NominationRequestResult> {
  if (admin.role !== Role.ADMIN) return bad("Admin only", 403);
  if (!z.uuid().safeParse(nominationId).success) return bad("Request not found", 404);
  const row = await db.solicitorNomination.findUnique({
    where: { id: nominationId },
    select: {
      status: true,
      projectId: true,
      project: { select: { title: true } },
      firm: { select: { name: true, status: true, contactEmail: true } },
    },
  });
  if (!row) return bad("Request not found", 404);
  if (row.status !== "PENDING") return bad("Only an open request can be re-sent", 409);
  if (row.firm.status !== "APPROVED") {
    return bad(
      "This firm is not approved at the moment, so the request can't be re-sent",
      409,
    );
  }
  if (!row.firm.contactEmail) {
    return bad("This firm has no contact email on the Solicitor panel", 409);
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SOLICITOR_INVITE_TTL_MS);
  const updated = await db.solicitorNomination.updateMany({
    where: { id: nominationId, status: "PENDING" },
    data: { tokenHash: sha256(token), expiresAt, sentTo: row.firm.contactEmail },
  });
  if (updated.count === 0) return bad("Only an open request can be re-sent", 409);
  const sent = await sendLink({
    nominationId,
    to: row.firm.contactEmail,
    firmName: row.firm.name,
    projectTitle: row.project.title,
    token,
    expiresAt,
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "PROJECT_SOLICITOR_FIRM_REASKED",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { nominationId, emailed: sent.emailed },
  });
  return { ok: true, data: sent };
}

/** Admin withdraws an open request (the link stops working). */
export async function withdrawFirmNomination(
  admin: Actor,
  nominationId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (admin.role !== Role.ADMIN) return bad("Admin only", 403);
  if (!z.uuid().safeParse(nominationId).success) return bad("Request not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const row = await db.solicitorNomination.findUnique({
    where: { id: nominationId },
    select: { projectId: true },
  });
  if (!row) return bad("Request not found", 404);
  const updated = await db.solicitorNomination.updateMany({
    where: { id: nominationId, status: "PENDING" },
    data: {
      status: "WITHDRAWN",
      withdrawnAt: now,
      withdrawnBy: admin.profileId,
      withdrawnReason: reason.data,
    },
  });
  if (updated.count === 0) return bad("Only an open request can be withdrawn", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "PROJECT_SOLICITOR_FIRM_WITHDRAWN",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { nominationId, reason: reason.data },
  });
  return { ok: true };
}

/** The project's open request, if any, for the Admin's Solicitor tab. */
export async function openFirmNomination(projectId: string, now: Date = new Date()) {
  if (!z.uuid().safeParse(projectId).success) return null;
  const row = await db.solicitorNomination.findFirst({
    where: { projectId, status: "PENDING" },
    select: {
      id: true,
      sentTo: true,
      requestedAt: true,
      expiresAt: true,
      firm: { select: { id: true, name: true, status: true } },
    },
  });
  return row ? { ...row, expired: row.expiresAt <= now } : null;
}

// ── The firm's side ──────────────────────────────────────────────────────

async function findByToken(token: unknown) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const tokenHash = sha256(token);
  const row = await db.solicitorNomination.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      status: true,
      tokenHash: true,
      expiresAt: true,
      projectId: true,
      firmId: true,
      requestedBy: true,
      appointedDirectlyReason: true,
      project: { select: { title: true } },
      firm: { select: { name: true, status: true } },
    },
  });
  if (!row || !hashesEqual(row.tokenHash, tokenHash)) return null;
  return row;
}

function problemFor(
  row: { status: string; expiresAt: Date; firm: { status: string } },
  now: Date,
): NominationProblem | null {
  if (row.status === "NOMINATED") return "used";
  if (row.status === "WITHDRAWN") return "withdrawn";
  if (row.expiresAt <= now) return "expired";
  return row.firm.status === "APPROVED" ? null : "firm";
}

export async function inspectFirmNomination(
  token: unknown,
  now: Date = new Date(),
): Promise<
  | { ok: true; firmName: string; projectTitle: string; expiresAt: Date }
  | { ok: false; problem: NominationProblem }
> {
  const row = await findByToken(token);
  if (!row) return { ok: false, problem: "invalid" };
  const problem = problemFor(row, now);
  if (problem) return { ok: false, problem };
  return {
    ok: true,
    firmName: row.firm.name,
    projectTitle: row.project.title,
    expiresAt: row.expiresAt,
  };
}

export function nominationLimits(ip: string): LimitSpec[] {
  return [
    { kind: "ip", identifier: ip, windowSeconds: 900, limit: 10 },
    { kind: "ip", identifier: ip, windowSeconds: 3600, limit: 20 },
  ];
}

export const nominateSchema = z
  .object({
    token: z.string().min(20).max(200),
    name: z.string().trim().min(2, "Enter the solicitor's full name").max(100),
    email: z.preprocess(
      (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
      z.email("Enter the solicitor's work email").max(320),
    ),
  })
  .strict();

export type NominateResult =
  | { ok: true; instructed: boolean; emailed: boolean }
  | { ok: false; problem: NominationProblem }
  | { ok: false; message: string };

/** Turns an appointment refusal into words for the firm (not the Admin). */
function messageForFirm(error: string, status: number): string | null {
  if (status === 400) return error;
  if (/not a Solicitor's/.test(error)) {
    return "This email belongs to a PropLink account that isn't a solicitor's. Enter the solicitor's own work email.";
  }
  if (/another firm/.test(error)) {
    return "This solicitor's PropLink account is with another firm. Name someone at your firm.";
  }
  if (/not active/.test(error)) {
    return "This solicitor's PropLink account is not active. Name someone else, or contact PropLink.";
  }
  return null;
}

/**
 * The firm names its Solicitor. Sends the normal invitation (or in-app
 * instruction) on behalf of the Admin who appointed the firm, then closes
 * the request. A refusal about the person leaves the request open so the
 * firm can name someone else.
 */
export async function nominateFirmSolicitor(
  raw: unknown,
  ip: string,
  now: Date = new Date(),
): Promise<NominateResult> {
  if (!(await consumeRateLimits("solicitor_nomination", nominationLimits(ip)))) {
    return { ok: false, problem: "limited" };
  }
  const parsed = nominateSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the form" };
  }
  const row = await findByToken(parsed.data.token);
  if (!row) return { ok: false, problem: "invalid" };
  const problem = problemFor(row, now);
  if (problem) return { ok: false, problem };

  // The appointment is made in the name of the Admin who appointed the firm.
  const requester = await db.profile.findUnique({
    where: { id: row.requestedBy },
    select: { role: true, legacyUserId: true },
  });
  if (requester?.role !== Role.ADMIN || !requester.legacyUserId) {
    return { ok: false, problem: "unavailable" };
  }
  const admin: Actor = {
    profileId: row.requestedBy,
    legacyUserId: requester.legacyUserId,
    role: Role.ADMIN,
  };
  const invited = await inviteSolicitor(
    admin,
    row.projectId,
    {
      email: parsed.data.email,
      name: parsed.data.name,
      firmId: row.firmId,
      overrideReason: row.appointedDirectlyReason ?? "",
    },
    now,
    { nominationId: row.id },
  );
  if (!invited.ok) {
    const message = messageForFirm(invited.error, invited.status);
    return message ? { ok: false, message } : { ok: false, problem: "unavailable" };
  }
  const closed = await db.solicitorNomination.updateMany({
    where: { id: row.id, status: "PENDING" },
    data: {
      status: "NOMINATED",
      nominatedAt: now,
      appointmentId: invited.data.solicitorId,
    },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "PROJECT_SOLICITOR_FIRM_NAMED",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: {
      nominationId: row.id,
      solicitorId: invited.data.solicitorId,
      firmId: row.firmId,
      via: "firm-link",
      closed: closed.count === 1,
    },
  });
  return {
    ok: true,
    instructed: invited.data.instructed,
    // Never hand the Solicitor's own invitation link to whoever holds the
    // firm's link: it goes only to the Solicitor's email.
    emailed: invited.data.emailed,
  };
}
