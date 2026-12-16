import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  ProjectSolicitorStatus,
  Role,
  SolicitorFirmStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import type { ServiceResult } from "@/services/landlord/listings";
import { bad, databaseRule, type Actor } from "@/services/projects/common";

/**
 * The approved Solicitor firm panel (ADR-086, OD-41, Phase S1). Admins with
 * the Solicitor management permission add firms, check each against the
 * public SRA register (manually for now), and approve, suspend or remove
 * them. A project Solicitor is appointed only from an APPROVED firm; the
 * database enforces it too. Suspending a firm blocks new appointments and
 * invitation acceptance, and lists its live projects for an Admin to decide;
 * it never cuts off a Solicitor in the middle of a deal. Every change is
 * audited. PropLink takes no referral fees from panel firms.
 */

const SRA_REGISTER_URL = "https://www.sra.org.uk/consumers/register/";
export { SRA_REGISTER_URL };

/** Insurance renewing within this many days is flagged to Admins. */
export const INSURANCE_WARNING_DAYS = 30;

const LIVE = [ProjectSolicitorStatus.INVITED, ProjectSolicitorStatus.ACTIVE];

const clean = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const optionalText = (min: number, max: number, label: string) =>
  z
    .string()
    .optional()
    .transform((value) => (value ? clean(value) : ""))
    .pipe(
      z.union([
        z.literal(""),
        z.string().min(min, `${label} is too short`).max(max, `${label} is too long`),
      ]),
    )
    .transform((value) => value || null);

const sraSchema = z
  .string()
  .optional()
  .transform((value) => (value ?? "").replace(/\s+/g, ""))
  .pipe(
    z.union([
      z.literal(""),
      z.string().regex(/^[0-9]{4,8}$/, "The SRA number is 4 to 8 digits"),
    ]),
  )
  .transform((value) => value || null);

const emailSchema = z
  .string()
  .optional()
  .transform((value) => (value ?? "").trim().toLowerCase())
  .pipe(z.union([z.literal(""), z.email("Enter a valid email address").max(320)]))
  .transform((value) => value || null);

const dateSchema = z
  .string()
  .optional()
  .transform((value) => (value ?? "").trim())
  .pipe(
    z.union([
      z.literal(""),
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date")
        .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), {
          message: "Use a valid date",
        }),
    ]),
  )
  .transform((value) => (value ? new Date(`${value}T00:00:00Z`) : null));

export const firmDetailsSchema = z
  .object({
    name: z
      .string()
      .transform(clean)
      .pipe(z.string().min(2, "Enter the firm's name").max(200, "Name is too long")),
    sraNumber: sraSchema,
    officeAddress: optionalText(5, 300, "Office address"),
    contactEmail: emailSchema,
    insuranceRenewsOn: dateSchema,
  })
  .strict();

const reasonSchema = z
  .string()
  .transform(clean)
  .pipe(
    z.string().min(3, "Give a short reason").max(500, "Keep it under 500 characters"),
  );

const approveSchema = z
  .object({
    registerChecked: z.literal(true, {
      error: "Confirm you checked the firm on the SRA register",
    }),
    checkNote: z
      .string()
      .transform(clean)
      .pipe(
        z
          .string()
          .min(
            3,
            "Note what you checked (e.g. 'SRA register: authorised, no conditions')",
          )
          .max(1000, "Keep the note under 1000 characters"),
      ),
    insuranceRenewsOn: dateSchema,
  })
  .strict();

async function allowed(actor: Actor): Promise<boolean> {
  return (
    actor.role === Role.ADMIN &&
    (await hasAdminPermission(actor.profileId, "SOLICITOR_MANAGEMENT"))
  );
}

const DENIED = () => bad("You need the Solicitor management permission", 403);

function ruleError(error: unknown): ServiceResult<never> | null {
  const rule = databaseRule(error);
  if (!rule) return null;
  if (rule.code === "23505") return bad("Another firm already has this SRA number", 409);
  if (/live appointment/.test(rule.message)) {
    return bad(
      "This firm still has a live appointment. Suspend it and replace the Solicitor first.",
      409,
    );
  }
  return bad("That change is not allowed for this firm", 409);
}

// ── Reading ──────────────────────────────────────────────────────────────

export type FirmListFilter = "all" | SolicitorFirmStatus;

/** Admin list, newest first, with live appointment counts. */
export async function listFirms(
  actor: Actor,
  filter: FirmListFilter = "all",
  now: Date = new Date(),
) {
  if (!(await allowed(actor))) return null;
  const firms = await db.solicitorFirm.findMany({
    where: filter === "all" ? {} : { status: filter },
    orderBy: [{ status: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      sraNumber: true,
      status: true,
      checkedAt: true,
      insuranceRenewsOn: true,
      _count: { select: { appointments: { where: { status: { in: LIVE } } } } },
    },
  });
  const soon = now.getTime() + INSURANCE_WARNING_DAYS * 86_400_000;
  return firms.map(({ _count, ...firm }) => ({
    ...firm,
    liveAppointments: _count.appointments,
    insuranceDue:
      firm.status === SolicitorFirmStatus.APPROVED &&
      firm.insuranceRenewsOn !== null &&
      firm.insuranceRenewsOn.getTime() <= soon,
  }));
}

/** One firm with its appointment history (Admin only). */
export async function getFirm(actor: Actor, firmId: string) {
  if (!(await allowed(actor))) return null;
  if (!z.uuid().safeParse(firmId).success) return null;
  return db.solicitorFirm.findUnique({
    where: { id: firmId },
    include: {
      checker: { select: { name: true } },
      changer: { select: { name: true } },
      creator: { select: { name: true } },
      appointments: {
        orderBy: { invitedAt: "desc" },
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
          invitedAt: true,
          endedAt: true,
          project: { select: { id: true, title: true, status: true } },
        },
      },
    },
  });
}

/** Firms an Admin may appoint a project Solicitor from. */
export async function approvedFirms() {
  return db.solicitorFirm.findMany({
    where: { status: SolicitorFirmStatus.APPROVED },
    orderBy: { name: "asc" },
    select: { id: true, name: true, sraNumber: true },
  });
}

/** Whether a firm can take a new appointment or have one accepted. */
export async function firmIsApproved(firmId: string): Promise<boolean> {
  if (!z.uuid().safeParse(firmId).success) return false;
  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { status: true },
  });
  return firm?.status === SolicitorFirmStatus.APPROVED;
}

/**
 * Counts for the Admin overview: firms waiting for a check, suspended or
 * unchecked firms still on a live project, and insurance renewing soon.
 */
export async function firmAttention(now: Date = new Date()) {
  const soon = new Date(now.getTime() + INSURANCE_WARNING_DAYS * 86_400_000);
  const [pending, oldestPending, notApprovedLive, insuranceDue] = await Promise.all([
    db.solicitorFirm.count({ where: { status: SolicitorFirmStatus.PENDING } }),
    db.solicitorFirm.findFirst({
      where: { status: SolicitorFirmStatus.PENDING },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    db.solicitorFirm.count({
      where: {
        status: { not: SolicitorFirmStatus.APPROVED },
        appointments: { some: { status: { in: LIVE } } },
      },
    }),
    db.solicitorFirm.count({
      where: {
        status: SolicitorFirmStatus.APPROVED,
        insuranceRenewsOn: { lte: soon },
      },
    }),
  ]);
  return {
    pending,
    oldestPendingAt: oldestPending?.createdAt ?? null,
    notApprovedLive,
    insuranceDue,
  };
}

// ── Changing ─────────────────────────────────────────────────────────────

/** Adds a firm to the panel, unchecked (PENDING). */
export async function createFirm(
  actor: Actor,
  raw: unknown,
): Promise<ServiceResult<{ firmId: string }>> {
  if (!(await allowed(actor))) return DENIED();
  const parsed = firmDetailsSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the details");
  const firmId = randomUUID();
  try {
    await db.solicitorFirm.create({
      data: { id: firmId, ...parsed.data, createdBy: actor.profileId },
    });
  } catch (error) {
    const refused = ruleError(error);
    if (refused) return refused;
    throw error;
  }
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_FIRM_ADDED",
    entity: "SolicitorFirm",
    entityId: firmId,
    meta: { name: parsed.data.name, sraNumber: parsed.data.sraNumber },
  });
  return { ok: true, data: { firmId } };
}

/**
 * Edits a firm's details. A new SRA number on an approved firm sends it
 * back to PENDING for a fresh check; a suspended firm's SRA number cannot
 * change (reinstate or remove it first). Removed firms never change.
 */
export async function updateFirm(
  actor: Actor,
  firmId: string,
  raw: unknown,
): Promise<ServiceResult<{ needsCheck: boolean }>> {
  if (!(await allowed(actor))) return DENIED();
  if (!z.uuid().safeParse(firmId).success) return bad("Firm not found", 404);
  const parsed = firmDetailsSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the details");
  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { status: true, sraNumber: true, updatedAt: true },
  });
  if (!firm) return bad("Firm not found", 404);
  if (firm.status === SolicitorFirmStatus.REMOVED) {
    return bad("A removed firm cannot be changed", 409);
  }
  const sraChanged = parsed.data.sraNumber !== firm.sraNumber;
  if (sraChanged && firm.status === SolicitorFirmStatus.SUSPENDED) {
    return bad(
      "Reinstate or remove a suspended firm before changing its SRA number",
      409,
    );
  }
  const needsCheck = sraChanged && firm.status === SolicitorFirmStatus.APPROVED;
  try {
    const updated = await db.solicitorFirm.updateMany({
      where: { id: firmId, status: firm.status, updatedAt: firm.updatedAt },
      data: {
        ...parsed.data,
        ...(needsCheck ? { status: SolicitorFirmStatus.PENDING } : {}),
      },
    });
    if (updated.count === 0) return bad("This firm changed; reload and try again", 409);
  } catch (error) {
    const refused = ruleError(error);
    if (refused) return refused;
    throw error;
  }
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_FIRM_UPDATED",
    entity: "SolicitorFirm",
    entityId: firmId,
    meta: {
      name: parsed.data.name,
      sraNumber: parsed.data.sraNumber,
      ...(sraChanged ? { previousSraNumber: firm.sraNumber } : {}),
      needsCheck,
    },
  });
  return { ok: true, data: { needsCheck } };
}

/**
 * Approves a PENDING firm, or reinstates a SUSPENDED one, after a recorded
 * check of the SRA register. Needs the SRA number on file.
 */
export async function approveFirm(
  actor: Actor,
  firmId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await allowed(actor))) return DENIED();
  if (!z.uuid().safeParse(firmId).success) return bad("Firm not found", 404);
  const parsed = approveSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { status: true, sraNumber: true, insuranceRenewsOn: true },
  });
  if (!firm) return bad("Firm not found", 404);
  if (
    firm.status !== SolicitorFirmStatus.PENDING &&
    firm.status !== SolicitorFirmStatus.SUSPENDED
  ) {
    return bad("Only an unchecked or suspended firm can be approved", 409);
  }
  if (!firm.sraNumber) return bad("Add the firm's SRA number first", 409);
  try {
    const updated = await db.solicitorFirm.updateMany({
      where: { id: firmId, status: firm.status },
      data: {
        status: SolicitorFirmStatus.APPROVED,
        checkedAt: now,
        checkedBy: actor.profileId,
        checkNote: parsed.data.checkNote,
        insuranceRenewsOn: parsed.data.insuranceRenewsOn ?? firm.insuranceRenewsOn,
      },
    });
    if (updated.count === 0) return bad("This firm changed; reload and try again", 409);
  } catch (error) {
    const refused = ruleError(error);
    if (refused) return refused;
    throw error;
  }
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action:
      firm.status === SolicitorFirmStatus.SUSPENDED
        ? "SOLICITOR_FIRM_REINSTATED"
        : "SOLICITOR_FIRM_APPROVED",
    entity: "SolicitorFirm",
    entityId: firmId,
    meta: { sraNumber: firm.sraNumber, checkNote: parsed.data.checkNote },
  });
  return { ok: true };
}

/**
 * Suspends an approved firm: no new appointments and no invitation can be
 * accepted. Its live projects are listed for an Admin to decide; nothing is
 * cut off automatically. Returns how many live appointments it has.
 */
export async function suspendFirm(
  actor: Actor,
  firmId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ liveAppointments: number }>> {
  return endOrSuspend(actor, firmId, rawReason, SolicitorFirmStatus.SUSPENDED, now);
}

/** Removes a firm for good. Refused while it has a live appointment. */
export async function removeFirm(
  actor: Actor,
  firmId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ liveAppointments: number }>> {
  return endOrSuspend(actor, firmId, rawReason, SolicitorFirmStatus.REMOVED, now);
}

async function endOrSuspend(
  actor: Actor,
  firmId: string,
  rawReason: unknown,
  next: typeof SolicitorFirmStatus.SUSPENDED | typeof SolicitorFirmStatus.REMOVED,
  now: Date,
): Promise<ServiceResult<{ liveAppointments: number }>> {
  if (!(await allowed(actor))) return DENIED();
  if (!z.uuid().safeParse(firmId).success) return bad("Firm not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { status: true },
  });
  if (!firm) return bad("Firm not found", 404);
  const from: SolicitorFirmStatus[] =
    next === SolicitorFirmStatus.SUSPENDED
      ? [SolicitorFirmStatus.APPROVED]
      : [
          SolicitorFirmStatus.PENDING,
          SolicitorFirmStatus.APPROVED,
          SolicitorFirmStatus.SUSPENDED,
        ];
  if (!from.includes(firm.status)) {
    return bad(
      next === SolicitorFirmStatus.SUSPENDED
        ? "Only an approved firm can be suspended"
        : "This firm has already been removed",
      409,
    );
  }
  const liveAppointments = await db.projectSolicitor.count({
    where: { firmId, status: { in: LIVE } },
  });
  if (next === SolicitorFirmStatus.REMOVED && liveAppointments > 0) {
    return bad(
      "This firm still has a live appointment. Suspend it and replace the Solicitor first.",
      409,
    );
  }
  try {
    const updated = await db.solicitorFirm.updateMany({
      where: { id: firmId, status: firm.status },
      data: {
        status: next,
        statusReason: reason.data,
        statusChangedAt: now,
        statusChangedBy: actor.profileId,
      },
    });
    if (updated.count === 0) return bad("This firm changed; reload and try again", 409);
  } catch (error) {
    const refused = ruleError(error);
    if (refused) return refused;
    throw error;
  }
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action:
      next === SolicitorFirmStatus.SUSPENDED
        ? "SOLICITOR_FIRM_SUSPENDED"
        : "SOLICITOR_FIRM_REMOVED",
    entity: "SolicitorFirm",
    entityId: firmId,
    meta: { reason: reason.data, liveAppointments },
  });
  return { ok: true, data: { liveAppointments } };
}
