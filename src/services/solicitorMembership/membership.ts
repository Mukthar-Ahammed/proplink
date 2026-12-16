import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import {
  ProjectSolicitorStatus,
  Role,
  SolicitorApplicationStatus,
  SolicitorDocumentKind,
  SolicitorFeeItemKind,
  SolicitorFeeScheduleStatus,
  SolicitorFirmStatus,
  UploadStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { sendSolicitorApplicationEmail } from "@/services/email/mailer";
import { notifyProfile } from "@/services/projects/common";
import { createDownloadLink } from "@/services/uploads/pipeline";

/**
 * Developer Brief v3.0 §2, §3, §6 (ADR-095): the Solicitor is a registered,
 * approved, paying member.
 *
 * - Anyone may apply as a Solicitor. The account has the SOLICITOR role but
 *   no project access: projects open only through an appointment (ADR-086).
 * - The application holds firm and regulatory details, insurance and the
 *   firm documents, uploaded through the secure pipeline. Documents never
 *   come by email; an Admin may upload one on the applicant's behalf.
 * - A fixed fee schedule (layer 1: fixed fees plus disbursements) is
 *   required before approval and is checked by the Admin. Each change is a
 *   new dated version that needs the Admin's approval; the latest approved
 *   version is the published one.
 * - The Admin approves (linking the account to a panel firm, created from
 *   the application when its SRA number is new), requests changes or
 *   rejects, each with a note and an email.
 */

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });
type Result<T = undefined> =
  { ok: true; data: T } | { ok: false; error: string; status: number };

export type SolicitorActor = { profileId: string; legacyUserId: string; role: Role };
export type AdminActor = { profileId: string; legacyUserId: string };

/** UK regions the Solicitor competition filters by (V3-4). */
export const SOLICITOR_REGIONS = [
  "London",
  "South East",
  "South West",
  "East of England",
  "West Midlands",
  "East Midlands",
  "Yorkshire and the Humber",
  "North West",
  "North East",
  "Wales",
  "Scotland",
  "Northern Ireland",
] as const;

export const SOLICITOR_WORK_TYPES = [
  "Residential conveyancing",
  "Commercial property",
  "Joint venture agreements",
  "Development finance",
  "Probate property",
  "Auction property",
] as const;

export const DOCUMENT_KIND_LABELS: Record<SolicitorDocumentKind, string> = {
  SRA_AUTHORISATION: "SRA authorisation",
  INSURANCE_CERTIFICATE: "Professional indemnity insurance certificate",
  FIRM_REGISTRATION: "Firm registration (e.g. Companies House)",
  OTHER: "Other supporting document",
};

/** Documents an application needs before it can be sent. */
export const REQUIRED_DOCUMENTS: SolicitorDocumentKind[] = [
  SolicitorDocumentKind.SRA_AUTHORISATION,
  SolicitorDocumentKind.INSURANCE_CERTIFICATE,
];

export const MAX_FEE_ITEMS = 30;
const EDITABLE: SolicitorApplicationStatus[] = [
  SolicitorApplicationStatus.DRAFT,
  SolicitorApplicationStatus.CHANGES_REQUESTED,
];

const limits = (profileId: string): LimitSpec[] => [
  { kind: "user", identifier: profileId, windowSeconds: 60, limit: 30 },
];

const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const text = (min: number, max: number) =>
  z.preprocess(blankToUndefined, z.string().trim().min(min).max(max).optional());
const pounds = z.preprocess(
  blankToUndefined,
  z.coerce
    .number()
    .finite()
    .min(0)
    .max(100_000_000)
    .transform((v) => BigInt(Math.round(v * 100)))
    .optional(),
);

export const applicationSchema = z
  .object({
    firmName: text(2, 160),
    sraFirmNumber: z.preprocess(
      blankToUndefined,
      z
        .string()
        .trim()
        .regex(/^[0-9]{3,10}$/, "SRA numbers are 3 to 10 digits")
        .optional(),
    ),
    sraSolicitorId: z.preprocess(
      blankToUndefined,
      z
        .string()
        .trim()
        .regex(/^[0-9]{3,10}$/, "SRA numbers are 3 to 10 digits")
        .optional(),
    ),
    officeAddress: text(5, 300),
    regions: z.array(z.enum(SOLICITOR_REGIONS)).max(12).default([]),
    experienceYears: z.preprocess(
      blankToUndefined,
      z.coerce.number().int().min(0).max(70).optional(),
    ),
    workTypes: z.array(z.enum(SOLICITOR_WORK_TYPES)).max(12).default([]),
    insurerName: text(2, 120),
    insuranceCover: pounds,
    insuranceRenewsOn: z.preprocess(
      blankToUndefined,
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date")
        .optional(),
    ),
  })
  .strict();

export const feeScheduleSchema = z
  .object({
    note: text(0, 1000),
    items: z
      .array(
        z.object({
          kind: z.enum(SolicitorFeeItemKind),
          label: z.string().trim().min(2, "Name each line").max(120),
          amount: z.coerce.number().finite().min(0).max(100_000_000),
        }),
      )
      .min(1, "Add at least one fixed fee")
      .max(MAX_FEE_ITEMS),
  })
  .strict()
  .refine((v) => v.items.some((i) => i.kind === SolicitorFeeItemKind.FEE), {
    message: "Add at least one fixed fee",
  });

/** What an application still needs before it can be sent. */
export function missingForSubmission(input: {
  firmName: string | null;
  sraFirmNumber: string | null;
  sraSolicitorId: string | null;
  officeAddress: string | null;
  regions: string[];
  experienceYears: number | null;
  insurerName: string | null;
  insuranceCoverGBP: bigint | null;
  insuranceRenewsOn: Date | null;
  documentKinds: SolicitorDocumentKind[];
  hasFeeSchedule: boolean;
  today?: Date;
}): string[] {
  const missing: string[] = [];
  if (!input.firmName) missing.push("Firm name");
  if (!input.sraFirmNumber) missing.push("SRA firm number");
  if (!input.sraSolicitorId) missing.push("Your SRA number");
  if (!input.officeAddress) missing.push("Office address");
  if (input.regions.length === 0) missing.push("At least one region");
  if (input.experienceYears == null) missing.push("Years of experience");
  if (!input.insurerName) missing.push("Insurer");
  if (input.insuranceCoverGBP == null) missing.push("Insurance cover");
  const today = input.today ?? new Date();
  if (!input.insuranceRenewsOn) missing.push("Insurance renewal date");
  else if (input.insuranceRenewsOn.getTime() < today.setUTCHours(0, 0, 0, 0)) {
    missing.push("Insurance that has not expired");
  }
  for (const kind of REQUIRED_DOCUMENTS) {
    if (!input.documentKinds.includes(kind)) missing.push(DOCUMENT_KIND_LABELS[kind]);
  }
  if (!input.hasFeeSchedule) missing.push("Fixed fee schedule");
  return missing;
}

// ── Reading ──────────────────────────────────────────────────────────

async function ensureApplication(profileId: string) {
  const existing = await db.solicitorApplication.findUnique({ where: { profileId } });
  if (existing) return existing;
  try {
    return await db.solicitorApplication.create({
      data: { id: randomUUID(), profileId },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return db.solicitorApplication.findUniqueOrThrow({ where: { profileId } });
    }
    throw error;
  }
}

const scheduleInclude = { items: { orderBy: { position: "asc" } } } as const;

/** The latest submitted-or-approved schedule, and the published (latest approved) one. */
async function schedulesFor(profileId: string) {
  const schedules = await db.solicitorFeeSchedule.findMany({
    where: { profileId },
    orderBy: { version: "desc" },
    include: scheduleInclude,
    take: 10,
  });
  return {
    latest: schedules[0] ?? null,
    pending:
      schedules.find((s) => s.status === SolicitorFeeScheduleStatus.SUBMITTED) ?? null,
    published:
      schedules.find((s) => s.status === SolicitorFeeScheduleStatus.APPROVED) ?? null,
  };
}

/**
 * Pre-v3.0 Solicitors were appointed through the Admin's firm panel
 * (ADR-086) and have no application; they keep their standing.
 */
async function hasLegacyAppointment(profileId: string): Promise<boolean> {
  const row = await db.projectSolicitor.findFirst({
    where: {
      profileId,
      status: { in: [ProjectSolicitorStatus.ACTIVE, ProjectSolicitorStatus.CLOSED] },
    },
    select: { id: true },
  });
  return !!row;
}

/** Approved by an Admin, or appointed before applications existed. */
export async function isApprovedSolicitor(profileId: string): Promise<boolean> {
  const application = await db.solicitorApplication.findUnique({
    where: { profileId },
    select: { status: true },
  });
  if (application?.status === SolicitorApplicationStatus.APPROVED) return true;
  if (application && application.status !== SolicitorApplicationStatus.DRAFT)
    return false;
  return hasLegacyAppointment(profileId);
}

export async function getMyApplication(actor: SolicitorActor) {
  if (actor.role !== Role.SOLICITOR) return null;
  const application = await ensureApplication(actor.profileId);
  const [documents, schedules, legacy] = await Promise.all([
    db.solicitorApplicationDocument.findMany({
      where: { applicationId: application.id, removedAt: null },
      orderBy: { createdAt: "asc" },
      include: {
        file: { select: { originalName: true, status: true, sizeBytes: true } },
      },
    }),
    schedulesFor(actor.profileId),
    application.status === SolicitorApplicationStatus.DRAFT
      ? hasLegacyAppointment(actor.profileId)
      : Promise.resolve(false),
  ]);
  const available = documents.filter((d) => d.file.status === UploadStatus.AVAILABLE);
  return {
    application,
    documents,
    schedules,
    legacy,
    editable: EDITABLE.includes(application.status),
    missing: missingForSubmission({
      ...application,
      documentKinds: available.map((d) => d.kind),
      hasFeeSchedule: !!(schedules.pending ?? schedules.published),
    }),
  };
}

// ── The applicant ────────────────────────────────────────────────────

async function editableApplication(actor: SolicitorActor) {
  if (actor.role !== Role.SOLICITOR)
    return bad("Only a Solicitor account can apply", 403);
  if (!(await consumeRateLimits("solicitor_application", limits(actor.profileId)))) {
    return bad("Too many changes; wait a minute", 429);
  }
  const application = await ensureApplication(actor.profileId);
  if (!EDITABLE.includes(application.status)) {
    return bad(
      application.status === SolicitorApplicationStatus.SUBMITTED
        ? "Your application is with PropLink; it can't change while it is reviewed"
        : "This application is closed",
      409,
    );
  }
  return { ok: true as const, application };
}

export async function saveApplication(
  actor: SolicitorActor,
  raw: unknown,
): Promise<Result> {
  const parsed = applicationSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
  const gate = await editableApplication(actor);
  if (!gate.ok) return gate;
  const v = parsed.data;
  await db.solicitorApplication.update({
    where: { id: gate.application.id },
    data: {
      firmName: v.firmName ?? null,
      sraFirmNumber: v.sraFirmNumber ?? null,
      sraSolicitorId: v.sraSolicitorId ?? null,
      officeAddress: v.officeAddress ?? null,
      regions: v.regions,
      experienceYears: v.experienceYears ?? null,
      workTypes: v.workTypes,
      insurerName: v.insurerName ?? null,
      insuranceCoverGBP: v.insuranceCover ?? null,
      insuranceRenewsOn: v.insuranceRenewsOn
        ? new Date(`${v.insuranceRenewsOn}T00:00:00Z`)
        : null,
    },
  });
  return { ok: true, data: undefined };
}

/**
 * The uploader's own clean document, uploaded through /api/uploads/files
 * (scanned, private) and not yet attached anywhere else.
 */
async function ownCleanDocument(ownerId: string, fileId: string) {
  if (!z.uuid().safeParse(fileId).success) return null;
  const file = await db.uploadedFile.findUnique({
    where: { id: fileId },
    select: {
      ownerId: true,
      purpose: true,
      status: true,
      solicitorDocument: { select: { id: true } },
    },
  });
  if (
    !file ||
    file.ownerId !== ownerId ||
    file.purpose !== "document" ||
    file.status !== UploadStatus.AVAILABLE ||
    file.solicitorDocument
  ) {
    return null;
  }
  return file;
}

export async function attachDocument(
  actor: SolicitorActor,
  input: { kind: unknown; fileId: string },
): Promise<Result<{ documentId: string }>> {
  const kind = z.enum(SolicitorDocumentKind).safeParse(input.kind);
  if (!kind.success) return bad("Choose what the document is");
  const gate = await editableApplication(actor);
  if (!gate.ok) return gate;
  const count = await db.solicitorApplicationDocument.count({
    where: { applicationId: gate.application.id, removedAt: null },
  });
  if (count >= 20) return bad("Remove a document before adding another", 409);
  if (!(await ownCleanDocument(actor.profileId, input.fileId))) {
    return bad("Upload the document again", 404);
  }
  const id = randomUUID();
  await db.solicitorApplicationDocument.create({
    data: {
      id,
      applicationId: gate.application.id,
      fileId: input.fileId,
      kind: kind.data,
      uploadedBy: actor.profileId,
    },
  });
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_DOCUMENT_UPLOADED",
    entity: "SolicitorApplication",
    entityId: gate.application.id,
    meta: { documentId: id, kind: kind.data },
  });
  return { ok: true, data: { documentId: id } };
}

export async function removeDocument(
  actor: SolicitorActor,
  documentId: string,
): Promise<Result> {
  const gate = await editableApplication(actor);
  if (!gate.ok) return gate;
  const removed = await db.solicitorApplicationDocument.updateMany({
    where: {
      id: documentId,
      applicationId: gate.application.id,
      byAdmin: false,
      removedAt: null,
    },
    data: { removedAt: new Date() },
  });
  if (removed.count === 0) return bad("Document not found", 404);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_DOCUMENT_REMOVED",
    entity: "SolicitorApplication",
    entityId: gate.application.id,
    meta: { documentId },
  });
  return { ok: true, data: undefined };
}

/** A new dated version of the fee schedule. One may wait for review at a time. */
export async function submitFeeSchedule(
  actor: SolicitorActor,
  raw: unknown,
): Promise<Result<{ version: number }>> {
  if (actor.role !== Role.SOLICITOR)
    return bad("Only a Solicitor account can do this", 403);
  const parsed = feeScheduleSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check the fee schedule");
  if (!(await consumeRateLimits("solicitor_application", limits(actor.profileId)))) {
    return bad("Too many changes; wait a minute", 429);
  }
  const application = await ensureApplication(actor.profileId);
  if (
    application.status === SolicitorApplicationStatus.SUBMITTED ||
    application.status === SolicitorApplicationStatus.REJECTED
  ) {
    return bad(
      "The fee schedule can't change while the application is reviewed or closed",
      409,
    );
  }
  const { latest, pending } = await schedulesFor(actor.profileId);
  if (pending && application.status === SolicitorApplicationStatus.APPROVED) {
    return bad("Your last change is waiting for PropLink's check", 409);
  }
  const version = (latest?.version ?? 0) + 1;
  try {
    await db.$transaction(async (tx) => {
      // Before approval the newest version is the one the Admin reviews;
      // older unreviewed versions are closed when the application is decided.
      const scheduleId = randomUUID();
      await tx.solicitorFeeSchedule.create({
        data: {
          id: scheduleId,
          profileId: actor.profileId,
          version,
          note: parsed.data.note ?? null,
        },
      });
      await tx.solicitorFeeScheduleItem.createMany({
        data: parsed.data.items.map((item, position) => ({
          scheduleId,
          position,
          kind: item.kind,
          label: item.label,
          amountGBP: BigInt(Math.round(item.amount * 100)),
        })),
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return bad("The fee schedule changed at the same time; try again", 409);
    }
    throw error;
  }
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_FEE_SCHEDULE_SUBMITTED",
    entity: "SolicitorFeeSchedule",
    entityId: actor.profileId,
    meta: { version },
  });
  return { ok: true, data: { version } };
}

export async function submitApplication(actor: SolicitorActor): Promise<Result> {
  const gate = await editableApplication(actor);
  if (!gate.ok) return gate;
  const view = await getMyApplication(actor);
  if (!view) return bad("Only a Solicitor account can apply", 403);
  if (view.missing.length > 0)
    return bad(`Still needed: ${view.missing.join(", ")}`, 409);
  const now = new Date();
  const updated = await db.solicitorApplication.updateMany({
    where: { id: gate.application.id, status: { in: EDITABLE } },
    // Sending again clears the previous decision; its note stays in the audit log.
    data: {
      status: SolicitorApplicationStatus.SUBMITTED,
      submittedAt: now,
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
    },
  });
  if (updated.count === 0) return bad("The application changed; reload the page", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_APPLICATION_SUBMITTED",
    entity: "SolicitorApplication",
    entityId: gate.application.id,
  });
  await notifyProfile(actor.profileId, "solicitor.application", (to) =>
    sendSolicitorApplicationEmail({ to, outcome: "received" }),
  );
  return { ok: true, data: undefined };
}

// ── The Admin ────────────────────────────────────────────────────────

export async function listApplications(filter: { status?: SolicitorApplicationStatus }) {
  return db.solicitorApplication.findMany({
    where: filter.status
      ? { status: filter.status }
      : { status: { not: SolicitorApplicationStatus.DRAFT } },
    orderBy: [{ submittedAt: "asc" }],
    take: 200,
    select: {
      id: true,
      status: true,
      firmName: true,
      sraFirmNumber: true,
      submittedAt: true,
      decidedAt: true,
      profile: { select: { name: true } },
    },
  });
}

export async function countPendingApplications(): Promise<number> {
  return db.solicitorApplication.count({
    where: { status: SolicitorApplicationStatus.SUBMITTED },
  });
}

export async function getApplicationForAdmin(applicationId: string) {
  const application = await db.solicitorApplication.findUnique({
    where: { id: applicationId },
    include: {
      profile: {
        select: { id: true, name: true, legacyUser: { select: { email: true } } },
      },
      firm: { select: { id: true, name: true, status: true } },
      documents: {
        where: { removedAt: null },
        orderBy: { createdAt: "asc" },
        include: { file: { select: { id: true, originalName: true, status: true } } },
      },
    },
  });
  if (!application) return null;
  const schedules = await schedulesFor(application.profileId);
  const existingFirm = application.sraFirmNumber
    ? await db.solicitorFirm.findFirst({
        where: { sraNumber: application.sraFirmNumber },
        select: { id: true, name: true, status: true },
      })
    : null;
  return { application, schedules, existingFirm };
}

/** A short-lived link to an application document, for the reviewing Admin. */
export async function adminDocumentLink(
  admin: AdminActor,
  documentId: string,
): Promise<Result<{ url: string }>> {
  const document = await db.solicitorApplicationDocument.findUnique({
    where: { id: documentId },
    select: { fileId: true, applicationId: true, removedAt: true },
  });
  if (!document || document.removedAt) return bad("Document not found", 404);
  const link = await createDownloadLink(
    { profileId: admin.profileId, role: Role.ADMIN },
    document.fileId,
  );
  if (!link.ok) return bad("This document is not available yet", 404);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_DOCUMENT_VIEWED",
    entity: "SolicitorApplication",
    entityId: document.applicationId,
    meta: { documentId },
  });
  return { ok: true, data: { url: link.url } };
}

/** Brief §6: "If someone cannot upload, Admin moves the document into the app." */
export async function attachDocumentByAdmin(
  admin: AdminActor,
  applicationId: string,
  input: { kind: unknown; fileId: string },
): Promise<Result<{ documentId: string }>> {
  const kind = z.enum(SolicitorDocumentKind).safeParse(input.kind);
  if (!kind.success) return bad("Choose what the document is");
  const application = await db.solicitorApplication.findUnique({
    where: { id: applicationId },
    select: { status: true },
  });
  if (!application) return bad("Application not found", 404);
  if (
    application.status === SolicitorApplicationStatus.APPROVED ||
    application.status === SolicitorApplicationStatus.REJECTED
  ) {
    return bad("This application is closed", 409);
  }
  if (!(await ownCleanDocument(admin.profileId, input.fileId))) {
    return bad("Upload the document again", 404);
  }
  const id = randomUUID();
  await db.solicitorApplicationDocument.create({
    data: {
      id,
      applicationId,
      fileId: input.fileId,
      kind: kind.data,
      uploadedBy: admin.profileId,
      byAdmin: true,
    },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_DOCUMENT_UPLOADED_BY_ADMIN",
    entity: "SolicitorApplication",
    entityId: applicationId,
    meta: { documentId: id, kind: kind.data },
  });
  return { ok: true, data: { documentId: id } };
}

const decisionSchema = z.object({
  note: z.preprocess(blankToUndefined, z.string().trim().max(1000).optional()),
});

type Decision = "approve" | "changes" | "reject";

export async function decideApplication(
  admin: AdminActor,
  applicationId: string,
  decision: Decision,
  raw: unknown,
): Promise<Result> {
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) return bad("The note is too long");
  const note = parsed.data.note ?? null;
  if (decision !== "approve" && !note) {
    return bad("Say what needs to change, or why the application is refused");
  }
  const application = await db.solicitorApplication.findUnique({
    where: { id: applicationId },
  });
  if (!application) return bad("Application not found", 404);
  if (application.status !== SolicitorApplicationStatus.SUBMITTED) {
    return bad("Only an application waiting for review can be decided", 409);
  }
  const now = new Date();

  if (decision === "approve") {
    const { pending, published } = await schedulesFor(application.profileId);
    const schedule = pending ?? published;
    if (!schedule) return bad("The fee schedule is missing", 409);
    if (!application.sraFirmNumber || !application.firmName) {
      return bad("The firm details are missing", 409);
    }
    try {
      await db.$transaction(async (tx) => {
        let firm = await tx.solicitorFirm.findFirst({
          where: { sraNumber: application.sraFirmNumber },
        });
        if (firm && firm.status !== SolicitorFirmStatus.APPROVED) {
          throw new Error(`FIRM_${firm.status}`);
        }
        if (!firm) {
          // The panel guard (ADR-086) adds a firm unchecked, then records the check.
          const created = await tx.solicitorFirm.create({
            data: {
              id: randomUUID(),
              name: application.firmName!,
              sraNumber: application.sraFirmNumber,
              officeAddress: application.officeAddress,
              insuranceRenewsOn: application.insuranceRenewsOn,
              createdBy: admin.profileId,
            },
          });
          firm = await tx.solicitorFirm.update({
            where: { id: created.id },
            data: {
              status: SolicitorFirmStatus.APPROVED,
              checkedAt: now,
              checkedBy: admin.profileId,
              checkNote: note ?? "Approved from the Solicitor's application",
              statusChangedAt: now,
              statusChangedBy: admin.profileId,
            },
          });
        }
        await tx.solicitorFeeSchedule.updateMany({
          where: {
            profileId: application.profileId,
            status: SolicitorFeeScheduleStatus.SUBMITTED,
            id: { not: schedule.id },
          },
          data: {
            status: SolicitorFeeScheduleStatus.REJECTED,
            decidedAt: now,
            decidedBy: admin.profileId,
            decisionNote: `Replaced by version ${schedule.version}`,
          },
        });
        if (schedule.status === SolicitorFeeScheduleStatus.SUBMITTED) {
          await tx.solicitorFeeSchedule.update({
            where: { id: schedule.id },
            data: {
              status: SolicitorFeeScheduleStatus.APPROVED,
              decidedAt: now,
              decidedBy: admin.profileId,
            },
          });
        }
        const done = await tx.solicitorApplication.updateMany({
          where: { id: applicationId, status: SolicitorApplicationStatus.SUBMITTED },
          data: {
            status: SolicitorApplicationStatus.APPROVED,
            firmId: firm.id,
            decidedAt: now,
            decidedBy: admin.profileId,
            decisionNote: note,
          },
        });
        if (done.count === 0) throw new Error("RACE");
      });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("FIRM_")) {
        return bad(
          "A firm with this SRA number is on the panel but not approved; review the firm first",
          409,
        );
      }
      if (error instanceof Error && error.message === "RACE") {
        return bad("The application changed; reload the page", 409);
      }
      throw error;
    }
  } else {
    const done = await db.solicitorApplication.updateMany({
      where: { id: applicationId, status: SolicitorApplicationStatus.SUBMITTED },
      data: {
        status:
          decision === "changes"
            ? SolicitorApplicationStatus.CHANGES_REQUESTED
            : SolicitorApplicationStatus.REJECTED,
        decidedAt: now,
        decidedBy: admin.profileId,
        decisionNote: note,
      },
    });
    if (done.count === 0) return bad("The application changed; reload the page", 409);
  }

  const action = {
    approve: "SOLICITOR_APPLICATION_APPROVED",
    changes: "SOLICITOR_APPLICATION_CHANGES_REQUESTED",
    reject: "SOLICITOR_APPLICATION_REJECTED",
  }[decision];
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action,
    entity: "SolicitorApplication",
    entityId: applicationId,
    meta: note ? { note } : undefined,
  });
  const outcome = (
    { approve: "approved", changes: "changes", reject: "rejected" } as const
  )[decision];
  await notifyProfile(application.profileId, "solicitor.application", (to) =>
    sendSolicitorApplicationEmail({ to, outcome, note }),
  );
  return { ok: true, data: undefined };
}

/** Later fee-schedule versions from an approved Solicitor, checked by the Admin. */
export async function listPendingFeeSchedules() {
  return db.solicitorFeeSchedule.findMany({
    where: {
      status: SolicitorFeeScheduleStatus.SUBMITTED,
      owner: { solicitorApplication: { status: SolicitorApplicationStatus.APPROVED } },
    },
    orderBy: { submittedAt: "asc" },
    include: { ...scheduleInclude, owner: { select: { name: true } } },
    take: 100,
  });
}

export async function decideFeeSchedule(
  admin: AdminActor,
  scheduleId: string,
  approve: boolean,
  raw: unknown,
): Promise<Result> {
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) return bad("The note is too long");
  const note = parsed.data.note ?? null;
  if (!approve && !note) return bad("Say why the fee schedule is refused");
  const schedule = await db.solicitorFeeSchedule.findUnique({
    where: { id: scheduleId },
    select: { profileId: true, version: true, status: true },
  });
  if (!schedule) return bad("Fee schedule not found", 404);
  if (!(await isApprovedSolicitor(schedule.profileId))) {
    return bad("Decide the application first; its fee schedule is checked with it", 409);
  }
  const done = await db.solicitorFeeSchedule.updateMany({
    where: { id: scheduleId, status: SolicitorFeeScheduleStatus.SUBMITTED },
    data: {
      status: approve
        ? SolicitorFeeScheduleStatus.APPROVED
        : SolicitorFeeScheduleStatus.REJECTED,
      decidedAt: new Date(),
      decidedBy: admin.profileId,
      decisionNote: note,
    },
  });
  if (done.count === 0) return bad("This fee schedule was already decided", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: approve
      ? "SOLICITOR_FEE_SCHEDULE_APPROVED"
      : "SOLICITOR_FEE_SCHEDULE_REJECTED",
    entity: "SolicitorFeeSchedule",
    entityId: scheduleId,
    meta: { version: schedule.version, ...(note ? { note } : {}) },
  });
  await notifyProfile(schedule.profileId, "solicitor.application", (to) =>
    sendSolicitorApplicationEmail({
      to,
      outcome: approve ? "fees_approved" : "fees_rejected",
      note,
    }),
  );
  return { ok: true, data: undefined };
}

/** The published fee schedule shown on the Solicitor's profile and to bidders. */
export async function publishedFeeSchedule(profileId: string) {
  const { published } = await schedulesFor(profileId);
  return published;
}

export type SolicitorPublicCard = {
  firmName: string;
  sraFirmNumber: string | null;
  regions: string[];
  workTypes: string[];
  experienceYears: number | null;
  insuranceInDate: boolean;
  fees: null | {
    version: number;
    approvedAt: Date | null;
    items: { kind: "FEE" | "DISBURSEMENT"; label: string; amountGBP: bigint }[];
  };
};

/**
 * Brief v3.0 §2 (ADR-095): what an approved Solicitor's profile shows: firm,
 * SRA firm number (public on the SRA register), regions, experience, work
 * types and the published fixed fee schedule. Never the documents, the
 * personal SRA number, the office address or the insurance figures. Null
 * until PropLink has approved the application.
 */
export async function solicitorPublicCard(
  profileId: string,
): Promise<SolicitorPublicCard | null> {
  const application = await db.solicitorApplication.findUnique({
    where: { profileId },
    select: {
      status: true,
      firmName: true,
      sraFirmNumber: true,
      regions: true,
      workTypes: true,
      experienceYears: true,
      insuranceRenewsOn: true,
    },
  });
  if (
    application?.status !== SolicitorApplicationStatus.APPROVED ||
    !application.firmName
  ) {
    return null;
  }
  const published = await publishedFeeSchedule(profileId);
  return {
    firmName: application.firmName,
    sraFirmNumber: application.sraFirmNumber,
    regions: application.regions,
    workTypes: application.workTypes,
    experienceYears: application.experienceYears,
    insuranceInDate:
      !!application.insuranceRenewsOn &&
      application.insuranceRenewsOn.getTime() >= Date.now(),
    fees: published
      ? {
          version: published.version,
          approvedAt: published.decidedAt,
          items: published.items.map((i) => ({
            kind: i.kind,
            label: i.label,
            amountGBP: i.amountGBP,
          })),
        }
      : null,
  };
}

/** A short-lived link to one of the applicant's own documents. */
export async function myDocumentLink(
  actor: SolicitorActor,
  documentId: string,
): Promise<Result<{ url: string }>> {
  const document = await db.solicitorApplicationDocument.findFirst({
    where: {
      id: documentId,
      removedAt: null,
      application: { profileId: actor.profileId },
    },
    select: { fileId: true, byAdmin: true },
  });
  if (!document || document.byAdmin) return bad("Document not found", 404);
  const link = await createDownloadLink(actor, document.fileId);
  if (!link.ok) return bad("This document is not available yet", 404);
  return { ok: true, data: { url: link.url } };
}
