import "server-only";

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ProjectSolicitorStatus, Role } from "@/generated/prisma/enums";
import { getServerEnv } from "@/env";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { getAgentAccountProvisioner } from "@/services/auth/agentAccountProvisioner";
import {
  appOrigin,
  consumeRateLimits,
  passwordSchema,
  type LimitSpec,
} from "@/services/auth/supabaseAuthService";
import {
  isMockMailer,
  sendSolicitorInstructionEmail,
  sendSolicitorInviteEmail,
} from "@/services/email/mailer";
import type { ServiceResult } from "@/services/landlord/listings";
import { bad, databaseRule, type Actor } from "@/services/projects/common";
import { firmIsApproved } from "@/services/projects/solicitorFirms";
import { announceAppointment, openChoice } from "@/services/projects/solicitorSelection";
import {
  isProjectSolicitor,
  solicitorProjectIds,
  solicitorWorkspace,
} from "@/services/projects/solicitorAccess";

/**
 * Solicitor accounts (Phase 4 Task 5, ADR-047; TRD SO-1 to SO-4; Q19-Q22).
 * The Solicitor comes from an APPROVED firm on the panel (ADR-086); a
 * suspended firm's invitations can be neither re-sent nor accepted.
 * One live Solicitor per project, appointed by Admin once agreed. A new
 * person gets an expiring single-use invitation (the Agent-invite pattern,
 * ADR-023: 256-bit token in the link's fragment, only its SHA-256 stored,
 * constant-time comparison); accepting creates a confirmed account the
 * database makes SOLICITOR. A person who already has a Solicitor account
 * gets an in-app instruction instead and accepts or declines it (ADR-086
 * S2), so one login serves several projects, always for one firm. MFA is
 * mandatory before any Solicitor page (ADR-030). Admin closes each
 * appointment when its project completes; access to that project ends and
 * its records stay read-only. Every step is audited.
 */

export const SOLICITOR_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CLAIM_TTL_MS = 5 * 60 * 1000;

export const SOLICITOR_INVITE_MESSAGES = {
  invalid:
    "This invitation link is not valid. Check you used the full link from the email.",
  expired: "This invitation has expired. Ask PropLink to send you a new one.",
  used: "This invitation has already been used. Sign in instead.",
  revoked:
    "This invitation has been withdrawn. Contact PropLink if you think this is a mistake.",
  exists: "An account already exists for this email. Contact PropLink.",
  firm: "Your firm's PropLink approval is on hold, so this invitation can't be accepted now. Contact PropLink.",
  unavailable: "We can't create Solicitor accounts right now. Please try again later.",
  limited: "Too many attempts. Please wait a few minutes and try again.",
} as const;
export type SolicitorInviteProblem = keyof typeof SOLICITOR_INVITE_MESSAGES;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function solicitorInviteUrl(token: string): string {
  return `${appOrigin()}/invite/solicitor#token=${token}`;
}

const inviteSchema = z.object({
  email: z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
    z.email("Enter a valid email address").max(320),
  ),
  name: z.string().trim().min(2, "Enter the Solicitor's name").max(100),
  firmId: z.uuid("Choose an approved firm"),
  /** ADR-086 S3: why the Admin appoints without (or against) the Lead's choice. */
  overrideReason: z
    .string()
    .optional()
    .transform((value) =>
      (value ?? "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .pipe(
      z.union([
        z.literal(""),
        z.string().min(3, "Give a short reason").max(500, "Keep it under 500 characters"),
      ]),
    )
    .transform((value) => value || null),
});

/** The Solicitor's acceptance: no conflict of interest, optional fee quote. */
export const confirmationSchema = z
  .object({
    noConflict: z.literal(true, {
      error: "Confirm you have no conflict of interest in acting on this project",
    }),
    feeQuote: z
      .string()
      .optional()
      .transform((value) => (value ?? "").replace(/[£,\s]/g, ""))
      .pipe(
        z.union([
          z.literal(""),
          z
            .string()
            .regex(
              /^\d{1,9}(\.\d{1,2})?$/,
              "Enter the fee in pounds, e.g. 2500 or 2500.50",
            ),
        ]),
      )
      .transform((value) => {
        if (!value) return null;
        const [whole, part = ""] = value.split(".");
        return BigInt(whole!) * BigInt(100) + BigInt(part.padEnd(2, "0"));
      }),
    feeQuoteNote: z
      .string()
      .optional()
      .transform((value) => (value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
      .pipe(z.union([z.literal(""), z.string().min(3, "Note is too short").max(500)]))
      .transform((value) => value || null),
  })
  .transform((value) => ({
    feeQuoteGBP: value.feeQuote,
    feeQuoteNote: value.feeQuoteNote,
  }));

type AccountMatch =
  | { kind: "none" }
  | { kind: "other" }
  | { kind: "solicitor"; profileId: string; name: string | null; active: boolean };

/**
 * Who already uses this email: nobody (a new person, invited by link), an
 * existing Solicitor account (instructed in the app, ADR-086 S2), or some
 * other account (refused: a Solicitor login is only ever a Solicitor's).
 */
async function accountForEmail(email: string): Promise<AccountMatch> {
  const rows = await db.$queryRaw<
    { id: string; role: string | null; name: string | null; active: boolean | null }[]
  >`
    SELECT u.id, p.role::text AS role, p.name, p.active
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE lower(u.email) = ${email}
    LIMIT 1
  `;
  const row = rows[0];
  if (row) {
    return row.role === Role.SOLICITOR
      ? {
          kind: "solicitor",
          profileId: row.id,
          name: row.name,
          active: row.active === true,
        }
      : { kind: "other" };
  }
  const legacy = await db.user.findUnique({ where: { email }, select: { id: true } });
  return legacy ? { kind: "other" } : { kind: "none" };
}

export type SolicitorInviteResult = ServiceResult<{
  solicitorId: string;
  emailed: boolean;
  /** True when an existing Solicitor account was instructed in the app. */
  instructed: boolean;
  /** Development only (mock mailer, not production): the link to hand over. */
  devInviteUrl?: string;
}>;

async function sendInvite(
  solicitorId: string,
  email: string,
  projectTitle: string,
  token: string,
  expiresAt: Date,
) {
  const url = solicitorInviteUrl(token);
  let emailed = true;
  try {
    await sendSolicitorInviteEmail({
      to: email,
      inviteUrl: url,
      expiresAt,
      projectTitle,
    });
  } catch {
    emailed = false;
  }
  const revealLink = isMockMailer() && getServerEnv().ALLOW_MOCKS;
  return {
    solicitorId,
    emailed,
    instructed: false,
    ...(revealLink ? { devInviteUrl: url } : {}),
  };
}

async function sendInstruction(
  solicitorId: string,
  email: string,
  projectTitle: string,
  firmName: string,
  expiresAt: Date,
) {
  let emailed = true;
  try {
    await sendSolicitorInstructionEmail({ to: email, projectTitle, firmName, expiresAt });
  } catch {
    emailed = false;
  }
  return { solicitorId, emailed, instructed: true };
}

/** The one firm a Solicitor account works for (from its appointments), if any. */
async function firmOfPerson(profileId: string): Promise<string | null> {
  const row = await db.projectSolicitor.findFirst({
    where: {
      profileId,
      status: {
        in: [
          ProjectSolicitorStatus.INVITED,
          ProjectSolicitorStatus.ACTIVE,
          ProjectSolicitorStatus.CLOSED,
        ],
      },
    },
    orderBy: { invitedAt: "asc" },
    select: { firmId: true },
  });
  return row?.firmId ?? null;
}

/**
 * Admin appoints the project's Solicitor from an approved firm (one live
 * Solicitor per project). A new person gets the single-use invitation link;
 * an existing Solicitor account gets an in-app instruction to accept or
 * decline, for the firm it already works for (ADR-086 S2).
 */
export async function inviteSolicitor(
  admin: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
  /** ADR-090: set when the appointed firm named this Solicitor itself. */
  options: {
    nominationId?: string;
    /** ADR-099: appointing a competition's winner; follows it unless a conflict was raised. */
    competition?: { follows: boolean };
  } = {},
): Promise<SolicitorInviteResult> {
  if (admin.role !== Role.ADMIN) return bad("Admin only", 403);
  if (!z.uuid().safeParse(projectId).success) return bad("Project not found", 404);
  // ADR-090: while a firm is asked to name its Solicitor, only that answer
  // can appoint (withdraw the request to appoint someone directly).
  const waiting = await db.solicitorNomination.findFirst({
    where: { projectId, status: "PENDING" },
    select: { id: true },
  });
  if (waiting && waiting.id !== options.nominationId) {
    return bad(
      "A firm has been asked to name its Solicitor for this project. Withdraw that request first.",
      409,
    );
  }
  const parsed = inviteSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the details");
  const { email, name, firmId, overrideReason } = parsed.data;
  // S3: the Lead Investor's open choice of this firm, with no conflict
  // raised by the Agent; otherwise the Admin records why.
  const choice = await openChoice(projectId);
  const followsChoice = options.competition
    ? options.competition.follows
    : choice !== null && choice.firmId === firmId && choice.agentResponse !== "CONFLICT";
  if (!followsChoice && !overrideReason) {
    return bad(
      options.competition
        ? "A conflict was raised about the winning bid. Exclude it, or give a reason to appoint anyway."
        : choice === null
          ? "The Lead Investor has not chosen a firm yet. Wait for their choice, or give a reason to appoint directly."
          : choice.firmId !== firmId
            ? "This is not the firm the Lead Investor chose. Give a reason to appoint it instead."
            : "The Agent raised a conflict about this firm. Reject the choice, or give a reason to appoint anyway.",
      409,
    );
  }
  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { name: true, status: true },
  });
  if (firm?.status !== "APPROVED") {
    return bad("Choose a firm that is approved on the Solicitor panel", 409);
  }
  const account = await accountForEmail(email);
  if (account.kind === "other") {
    return bad(
      "This email belongs to a PropLink account that is not a Solicitor's. Use the Solicitor's work email.",
      409,
    );
  }
  if (account.kind === "solicitor") {
    if (!account.active) return bad("This Solicitor account is not active", 409);
    const ownFirm = await firmOfPerson(account.profileId);
    if (ownFirm && ownFirm !== firmId) {
      return bad(
        "This Solicitor works for another firm on the panel. Choose that firm, or a different Solicitor.",
        409,
      );
    }
  }
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { title: true },
  });
  if (!project) return bad("Project not found", 404);
  const token = account.kind === "none" ? randomBytes(32).toString("base64url") : null;
  const expiresAt = new Date(now.getTime() + SOLICITOR_INVITE_TTL_MS);
  const solicitorId = randomUUID();
  try {
    await db.$transaction(async (tx) => {
      await tx.projectSolicitor.create({
        data: {
          id: solicitorId,
          projectId,
          email,
          name: account.kind === "solicitor" && account.name ? account.name : name,
          firm: firm.name,
          firmId,
          profileId: account.kind === "solicitor" ? account.profileId : null,
          tokenHash: token ? sha256(token) : null,
          expiresAt,
          invitedBy: admin.profileId,
          appointedDirectlyReason: followsChoice ? null : overrideReason,
        },
      });
      // Close the open choice: appointed when it is this firm, otherwise
      // turned down with the Admin's recorded reason.
      if (choice) {
        const decided = await tx.solicitorSelection.updateMany({
          where: { id: choice.id, status: "PROPOSED" },
          data:
            choice.firmId === firmId
              ? {
                  status: "APPOINTED",
                  appointmentId: solicitorId,
                  decidedAt: now,
                  decidedBy: admin.profileId,
                  decisionNote: overrideReason,
                }
              : {
                  status: "REJECTED",
                  decidedAt: now,
                  decidedBy: admin.profileId,
                  decisionNote: `Appointed another firm: ${overrideReason}`.slice(0, 500),
                },
        });
        if (decided.count === 0) throw new ChoiceChanged();
      }
    });
  } catch (error) {
    if (error instanceof ChoiceChanged) {
      return bad("The Lead Investor's choice changed; reload and try again", 409);
    }
    const rule = databaseRule(error);
    if (rule?.code === "23505") {
      return bad("This project already has a Solicitor (or a pending invitation)", 409);
    }
    if (rule && /approved firm/.test(rule.message)) {
      return bad("Choose a firm that is approved on the Solicitor panel", 409);
    }
    if (rule && /one firm/.test(rule.message)) {
      return bad(
        "This Solicitor works for another firm on the panel. Choose that firm, or a different Solicitor.",
        409,
      );
    }
    if (rule && /active Solicitor account/.test(rule.message)) {
      return bad("This Solicitor account is not active", 409);
    }
    if (rule && /Lead Investor/.test(rule.message)) {
      return bad("The Lead Investor's choice changed; reload and try again", 409);
    }
    if (rule) return bad("Solicitors are appointed to live projects only", 409);
    throw error;
  }
  const sent = token
    ? await sendInvite(solicitorId, email, project.title, token, expiresAt)
    : await sendInstruction(solicitorId, email, project.title, firm.name, expiresAt);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: sent.instructed
      ? "PROJECT_SOLICITOR_INSTRUCTED"
      : "PROJECT_SOLICITOR_INVITED",
    entity: "InvestorProject",
    entityId: projectId,
    meta: {
      solicitorId,
      firmId,
      firm: firm.name,
      emailed: sent.emailed,
      ...(choice ? { selectionId: choice.id, followsChoice } : {}),
      ...(followsChoice ? {} : { appointedDirectlyReason: overrideReason }),
      ...(options.nominationId ? { nominationId: options.nominationId } : {}),
    },
  });
  await announceAppointment(projectId, firm.name);
  return { ok: true, data: sent };
}

class ChoiceChanged extends Error {}

/**
 * Re-sends a pending appointment: a new person gets a fresh link (the old
 * one stops working); an existing account's instruction gets a new expiry
 * and a reminder. Both restart the 7 days.
 */
export async function resendSolicitorInvite(
  admin: Actor,
  solicitorId: string,
  now: Date = new Date(),
): Promise<SolicitorInviteResult> {
  if (admin.role !== Role.ADMIN) return bad("Admin only", 403);
  if (!z.uuid().safeParse(solicitorId).success) return bad("Invitation not found", 404);
  const pending = await db.projectSolicitor.findUnique({
    where: { id: solicitorId },
    select: { firmId: true, profileId: true },
  });
  if (!pending) return bad("Invitation not found", 404);
  if (!(await firmIsApproved(pending.firmId))) {
    return bad(
      "This firm is not approved at the moment, so the invitation can't be re-sent",
      409,
    );
  }
  const token = pending.profileId ? null : randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SOLICITOR_INVITE_TTL_MS);
  const updated = await db.projectSolicitor.updateMany({
    where: {
      id: solicitorId,
      status: ProjectSolicitorStatus.INVITED,
      profileId: pending.profileId,
    },
    data: token ? { tokenHash: sha256(token), expiresAt } : { expiresAt },
  });
  if (updated.count === 0) return bad("Only a pending invitation can be re-sent", 409);
  const row = await db.projectSolicitor.findUniqueOrThrow({
    where: { id: solicitorId },
    select: {
      email: true,
      firm: true,
      projectId: true,
      project: { select: { title: true } },
    },
  });
  const sent = token
    ? await sendInvite(solicitorId, row.email, row.project.title, token, expiresAt)
    : await sendInstruction(
        solicitorId,
        row.email,
        row.project.title,
        row.firm,
        expiresAt,
      );
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "PROJECT_SOLICITOR_REINVITED",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { solicitorId, emailed: sent.emailed, instructed: sent.instructed },
  });
  return { ok: true, data: sent };
}

const reasonSchema = z
  .string()
  .transform((value) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
  .pipe(
    z.string().min(3, "Give a short reason").max(500, "Keep it under 500 characters"),
  );

/**
 * Admin ends an appointment: a pending invitation is revoked; an active
 * account is closed (project completion), so access ends and its records
 * stay read-only.
 */
export async function endSolicitor(
  admin: Actor,
  solicitorId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (admin.role !== Role.ADMIN) return bad("Admin only", 403);
  if (!z.uuid().safeParse(solicitorId).success) return bad("Solicitor not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const row = await db.projectSolicitor.findUnique({
    where: { id: solicitorId },
    select: { status: true, projectId: true, profileId: true },
  });
  if (!row) return bad("Solicitor not found", 404);
  const next =
    row.status === ProjectSolicitorStatus.INVITED
      ? ProjectSolicitorStatus.REVOKED
      : row.status === ProjectSolicitorStatus.ACTIVE
        ? ProjectSolicitorStatus.CLOSED
        : null;
  if (!next) return bad("This appointment has already ended", 409);
  const updated = await db.projectSolicitor.updateMany({
    where: { id: solicitorId, status: row.status },
    data: {
      status: next,
      endedAt: now,
      endedBy: admin.profileId,
      endedReason: reason.data,
    },
  });
  if (updated.count === 0)
    return bad("This appointment changed; reload and try again", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action:
      next === ProjectSolicitorStatus.CLOSED
        ? "PROJECT_SOLICITOR_CLOSED"
        : "PROJECT_SOLICITOR_REVOKED",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { solicitorId, reason: reason.data },
  });
  return { ok: true };
}

export async function listProjectSolicitors(projectId: string, now: Date = new Date()) {
  if (!z.uuid().safeParse(projectId).success) return [];
  const rows = await db.projectSolicitor.findMany({
    where: { projectId },
    orderBy: { invitedAt: "desc" },
    select: {
      id: true,
      email: true,
      name: true,
      firm: true,
      firmId: true,
      status: true,
      invitedAt: true,
      expiresAt: true,
      acceptedAt: true,
      endedAt: true,
      endedReason: true,
      profileId: true,
    },
  });
  return rows.map(({ profileId, ...row }) => ({
    ...row,
    instruction: profileId !== null && row.status === ProjectSolicitorStatus.INVITED,
    expired: row.status === ProjectSolicitorStatus.INVITED && row.expiresAt <= now,
  }));
}

// ── Invitee ──────────────────────────────────────────────────────────────

async function findByToken(token: string) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const tokenHash = sha256(token);
  const row = await db.projectSolicitor.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      email: true,
      status: true,
      expiresAt: true,
      tokenHash: true,
      projectId: true,
      project: { select: { title: true } },
      firmRecord: { select: { status: true } },
    },
  });
  if (!row?.tokenHash || !hashesEqual(row.tokenHash, tokenHash)) return null;
  return row;
}

function problemFor(row: {
  status: ProjectSolicitorStatus;
  expiresAt: Date;
  firmRecord: { status: string };
}): SolicitorInviteProblem | null {
  if (
    row.status === ProjectSolicitorStatus.ACTIVE ||
    row.status === ProjectSolicitorStatus.CLOSED
  ) {
    return "used";
  }
  if (row.status === ProjectSolicitorStatus.REVOKED) return "revoked";
  if (row.expiresAt <= new Date()) return "expired";
  return row.firmRecord.status === "APPROVED" ? null : "firm";
}

export async function inspectSolicitorInvite(
  token: string,
): Promise<
  | { ok: true; email: string; projectTitle: string }
  | { ok: false; problem: SolicitorInviteProblem }
> {
  const row = await findByToken(token);
  if (!row) return { ok: false, problem: "invalid" };
  const problem = problemFor(row);
  if (problem) return { ok: false, problem };
  return { ok: true, email: row.email, projectTitle: row.project.title };
}

export function solicitorAcceptLimits(ip: string): LimitSpec[] {
  return [
    { kind: "ip", identifier: ip, windowSeconds: 900, limit: 10 },
    { kind: "ip", identifier: ip, windowSeconds: 3600, limit: 20 },
  ];
}

export const acceptSolicitorSchema = z
  .object({
    token: z.string().min(20).max(200),
    name: z.string().trim().min(2, "Enter your full name").max(100),
    password: passwordSchema,
    acceptTerms: z.literal(true, { error: "You must accept the terms to continue" }),
    noConflict: z.literal(true, {
      error: "Confirm you have no conflict of interest in acting on this project",
    }),
    feeQuote: z.string().max(40).optional(),
    feeQuoteNote: z.string().max(600).optional(),
  })
  .strict();

export type SolicitorAcceptResult =
  | {
      ok: true;
      email: string;
      authUserId: string;
      solicitorId: string;
      projectId: string;
    }
  | { ok: false; problem: SolicitorInviteProblem }
  | { ok: false; validation: string };

/**
 * Accepts the invitation: a short-lived server-written claim lets the
 * database create exactly one SOLICITOR profile for exactly the invited
 * email, bound to this project, and mark the appointment ACTIVE. Fails
 * closed unless the result is exactly that.
 */
export async function acceptSolicitorInvite(
  raw: unknown,
  ip: string,
): Promise<SolicitorAcceptResult> {
  if (!(await consumeRateLimits("solicitor_invite_accept", solicitorAcceptLimits(ip)))) {
    return { ok: false, problem: "limited" };
  }
  const parsed = acceptSolicitorSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, validation: parsed.error.issues[0]?.message ?? "Check the form" };
  }
  const { token, name, password } = parsed.data;
  const confirmation = confirmationSchema.safeParse(parsed.data);
  if (!confirmation.success) {
    return {
      ok: false,
      validation: confirmation.error.issues[0]?.message ?? "Check the form",
    };
  }
  const row = await findByToken(token);
  if (!row) return { ok: false, problem: "invalid" };
  const problem = problemFor(row);
  if (problem) return { ok: false, problem };
  // S3: record the confirmation and quote while still invited; the database
  // refuses to make the appointment ACTIVE without the confirmation.
  const confirmed = await db.projectSolicitor.updateMany({
    where: { id: row.id, status: ProjectSolicitorStatus.INVITED, profileId: null },
    data: { conflictConfirmedAt: new Date(), ...confirmation.data },
  });
  if (confirmed.count === 0) return { ok: false, problem: "used" };

  const nonce = randomBytes(32).toString("base64url");
  const nonceDigest = sha256(nonce);
  try {
    await db.$executeRaw`
      INSERT INTO private.solicitor_invite_claims
        (nonce_digest, email_digest, "solicitorId", name, "expiresAt")
      VALUES
        (${nonceDigest}, ${sha256(row.email)}, ${row.id}::uuid, ${name},
         ${new Date(Date.now() + CLAIM_TTL_MS)})
    `;
    const provisioned = await getAgentAccountProvisioner().createConfirmedUser({
      email: row.email,
      password,
      signupNonce: nonce,
    });
    if (!provisioned.ok) return { ok: false, problem: provisioned.reason };

    const appointment = await db.projectSolicitor.findUnique({
      where: { id: row.id },
      select: { status: true, profileId: true },
    });
    const profile = await db.profile.findUnique({
      where: { id: provisioned.authUserId },
      select: { role: true },
    });
    if (
      profile?.role !== Role.SOLICITOR ||
      appointment?.status !== ProjectSolicitorStatus.ACTIVE ||
      appointment.profileId !== provisioned.authUserId
    ) {
      console.error(
        JSON.stringify({
          event: "auth.solicitor_invite_profile_mismatch",
          solicitorId: row.id,
        }),
      );
      return { ok: false, problem: "unavailable" };
    }
    return {
      ok: true,
      email: row.email,
      authUserId: provisioned.authUserId,
      solicitorId: row.id,
      projectId: row.projectId,
    };
  } finally {
    await db.$executeRaw`
      DELETE FROM private.solicitor_invite_claims WHERE nonce_digest = ${nonceDigest}
    `;
  }
}

// ── The Solicitor's own access ───────────────────────────────────────────

export { isProjectSolicitor, solicitorProjectIds };

const declineSchema = z
  .string()
  .transform((value) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(3, "Tell PropLink briefly why (for example a conflict of interest)")
      .max(500, "Keep it under 500 characters"),
  );

/**
 * The Solicitor accepts or declines an in-app instruction (ADR-086 S2).
 * Only the instructed account, only while pending, unexpired and the firm
 * is approved. Accepting opens that one project; declining needs a reason
 * and ends the instruction.
 */
export async function respondToInstruction(
  solicitor: Actor,
  appointmentId: string,
  raw: {
    accept: boolean;
    reason?: unknown;
    noConflict?: unknown;
    feeQuote?: unknown;
    feeQuoteNote?: unknown;
  },
  now: Date = new Date(),
): Promise<ServiceResult<{ projectId: string }>> {
  if (solicitor.role !== Role.SOLICITOR) return bad("Solicitors only", 403);
  if (!z.uuid().safeParse(appointmentId).success)
    return bad("Instruction not found", 404);
  const row = await db.projectSolicitor.findFirst({
    where: { id: appointmentId, profileId: solicitor.profileId },
    select: {
      status: true,
      expiresAt: true,
      projectId: true,
      invitedBy: true,
      firmRecord: { select: { status: true } },
    },
  });
  if (!row) return bad("Instruction not found", 404);
  if (row.status !== ProjectSolicitorStatus.INVITED) {
    return bad("This instruction has already been answered or withdrawn", 409);
  }
  if (row.expiresAt <= now) {
    return bad("This instruction has expired. Ask PropLink to send it again.", 409);
  }
  let reason: string | null = null;
  let confirmation: { feeQuoteGBP: bigint | null; feeQuoteNote: string | null } | null =
    null;
  if (raw.accept) {
    const parsed = confirmationSchema.safeParse({
      noConflict: raw.noConflict,
      feeQuote: typeof raw.feeQuote === "string" ? raw.feeQuote : undefined,
      feeQuoteNote: typeof raw.feeQuoteNote === "string" ? raw.feeQuoteNote : undefined,
    });
    if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
    confirmation = parsed.data;
    if (row.firmRecord.status !== "APPROVED") {
      return bad(SOLICITOR_INVITE_MESSAGES.firm, 409);
    }
  } else {
    const parsed = declineSchema.safeParse(
      typeof raw.reason === "string" ? raw.reason : "",
    );
    if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Give a reason");
    reason = parsed.data;
  }
  try {
    const updated = await db.projectSolicitor.updateMany({
      where: {
        id: appointmentId,
        profileId: solicitor.profileId,
        status: ProjectSolicitorStatus.INVITED,
      },
      data: confirmation
        ? {
            status: ProjectSolicitorStatus.ACTIVE,
            acceptedAt: now,
            conflictConfirmedAt: now,
            ...confirmation,
          }
        : {
            status: ProjectSolicitorStatus.REVOKED,
            endedAt: now,
            endedBy: solicitor.profileId,
            endedReason: reason,
          },
    });
    if (updated.count === 0) {
      return bad("This instruction changed; reload and try again", 409);
    }
  } catch (error) {
    const rule = databaseRule(error);
    if (rule && /approved/.test(rule.message)) {
      return bad(SOLICITOR_INVITE_MESSAGES.firm, 409);
    }
    if (rule) return bad("This instruction can't be accepted. Contact PropLink.", 409);
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: raw.accept ? "PROJECT_SOLICITOR_ACCEPTED" : "PROJECT_SOLICITOR_DECLINED",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { solicitorId: appointmentId, ...(reason ? { reason } : {}) },
  });
  return { ok: true, data: { projectId: row.projectId } };
}

/**
 * The Solicitor's home: instructions waiting for an answer, the projects
 * they are working on, and finished ones (titles only; no access).
 */
export async function listMyAppointments(viewer: Actor, now: Date = new Date()) {
  if (viewer.role !== Role.SOLICITOR) return null;
  const rows = await db.projectSolicitor.findMany({
    where: {
      profileId: viewer.profileId,
      status: {
        in: [
          ProjectSolicitorStatus.INVITED,
          ProjectSolicitorStatus.ACTIVE,
          ProjectSolicitorStatus.CLOSED,
        ],
      },
    },
    orderBy: { invitedAt: "desc" },
    select: {
      id: true,
      status: true,
      firm: true,
      expiresAt: true,
      acceptedAt: true,
      endedAt: true,
      project: { select: { id: true, title: true, status: true } },
    },
  });
  return {
    pending: rows.filter(
      (row) => row.status === ProjectSolicitorStatus.INVITED && row.expiresAt > now,
    ),
    active: rows.filter((row) => row.status === ProjectSolicitorStatus.ACTIVE),
    closed: rows.filter((row) => row.status === ProjectSolicitorStatus.CLOSED),
  };
}

/**
 * One of the Solicitor's projects with its parties (their work needs
 * identities). Null unless they are (or were, until an Admin closed the
 * workspace) the Solicitor of exactly this project; `readOnly` then says the
 * workspace is closed and its records are for reading only.
 */
export async function getSolicitorProject(viewer: Actor, projectId: string) {
  const workspace = await solicitorWorkspace(viewer, projectId);
  if (!workspace) return null;
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    include: {
      agent: {
        select: {
          id: true,
          name: true,
          verificationBadge: { select: { profileId: true } },
        },
      },
      lead: {
        select: {
          id: true,
          name: true,
          verificationBadge: { select: { profileId: true } },
        },
      },
      listing: {
        select: {
          title: true,
          ownerId: true,
          owner: {
            select: { name: true, verificationBadge: { select: { profileId: true } } },
          },
        },
      },
    },
  });
  return project ? { ...project, readOnly: workspace === "READ_ONLY" } : null;
}
