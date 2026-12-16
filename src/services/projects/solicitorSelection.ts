import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  InvestorProjectStatus,
  ProjectSolicitorStatus,
  Role,
  SolicitorAgentResponse,
  SolicitorFirmStatus,
  SolicitorSelectionStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  sendSolicitorChoiceEmail,
  type SolicitorChoiceNotice,
} from "@/services/email/mailer";
import { notifyProfile } from "@/services/landlord/marketplace";
import type { ServiceResult } from "@/services/landlord/listings";
import {
  bad,
  databaseRule,
  PROJECT_PATH,
  VISIBLE_TO_INVESTORS,
  type Actor,
} from "@/services/projects/common";
import { approvedFirms } from "@/services/projects/solicitorFirms";

/**
 * Choosing the project Solicitor (ADR-086 Phase S3, OD-41). The investors'
 * money is at risk, so the Lead Investor chooses an approved panel firm for
 * them and declares any link to it. The Agent earns from the deal, so they
 * cannot choose or veto: they may confirm they have no link, or raise a
 * specific conflict for the Admin to decide. The Admin appoints from the
 * open choice (solicitors.ts) or rejects it with a reason; appointing any
 * other way, or over a raised conflict, needs a recorded reason. Every step
 * is audited, and the database enforces each rule again.
 */

const LIVE = [ProjectSolicitorStatus.INVITED, ProjectSolicitorStatus.ACTIVE];
const CLOSED_PROJECT: InvestorProjectStatus[] = [
  InvestorProjectStatus.SOLD,
  InvestorProjectStatus.CLOSED,
];

const clean = (value: string) =>
  value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const text = (min: number, max: number, message: string) =>
  z
    .string()
    .transform(clean)
    .pipe(z.string().min(min, message).max(max, `Keep it under ${max} characters`));

const optionalNote = z
  .string()
  .optional()
  .transform((value) => (value ? clean(value) : ""))
  .pipe(z.union([z.literal(""), z.string().min(3, "Note is too short").max(500)]))
  .transform((value) => value || null);

export const proposeSchema = z
  .object({
    firmId: z.uuid("Choose a firm from the panel"),
    hasLink: z.boolean(),
    linkNote: z.string().optional(),
    note: optionalNote,
  })
  .strict()
  .transform((value, ctx) => {
    let linkNote: string | null = null;
    if (value.hasLink) {
      const parsed = text(3, 500, "Describe your link to the firm").safeParse(
        value.linkNote ?? "",
      );
      if (!parsed.success) {
        ctx.addIssue({ code: "custom", message: parsed.error.issues[0]!.message });
        return z.NEVER;
      }
      linkNote = parsed.data;
    }
    return { firmId: value.firmId, hasLink: value.hasLink, linkNote, note: value.note };
  });

export const answerSchema = z
  .object({
    response: z.enum(["NO_LINK", "CONFLICT"]),
    note: z.string().optional(),
  })
  .strict()
  .transform((value, ctx) => {
    if (value.response === "NO_LINK") {
      return { response: SolicitorAgentResponse.NO_LINK, note: null };
    }
    const parsed = text(10, 1000, "Explain the conflict (at least a sentence)").safeParse(
      value.note ?? "",
    );
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: parsed.error.issues[0]!.message });
      return z.NEVER;
    }
    return { response: SolicitorAgentResponse.CONFLICT, note: parsed.data };
  });

const reasonSchema = text(3, 500, "Give a short reason");

function refused(error: unknown): ServiceResult<never> | null {
  const rule = databaseRule(error);
  if (!rule) return null;
  if (rule.code === "23505") {
    return bad("There is already an open choice for this project", 409);
  }
  if (/approved firm/.test(rule.message)) return bad("Choose an approved firm", 409);
  if (/already has a Solicitor/.test(rule.message)) {
    return bad("The project already has a Solicitor", 409);
  }
  return bad("That is not allowed for this choice", 409);
}

async function tell(
  profileId: string | null,
  notice: SolicitorChoiceNotice,
  projectId: string,
  projectTitle: string,
  firmName: string,
  path: (id: string) => string,
) {
  if (!profileId) return;
  await notifyProfile(profileId, "project.solicitor", (to) =>
    sendSolicitorChoiceEmail({
      to,
      notice,
      projectTitle,
      firmName,
      path: path(projectId),
    }),
  );
}

// ── Reading ──────────────────────────────────────────────────────────────

export type SolicitorChoiceRole = "LEAD" | "AGENT" | "ADMIN" | "INVESTOR";

const pounds = (pence: bigint | null) =>
  pence === null
    ? null
    : new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
        maximumFractionDigits: 2,
      }).format(Number(pence) / 100);

/**
 * What each party sees about the project's Solicitor. The Lead Investor,
 * Agent and Admin see the choice, both declarations and the fee quote;
 * other investors see only the appointed firm (Q19: they know who holds
 * the money before pledging). Null when the viewer has no part in it.
 */
export async function solicitorChoiceView(viewer: Actor, projectId: string) {
  if (!z.uuid().safeParse(projectId).success) return null;
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { id: true, status: true, agentId: true, leadInvestorId: true },
  });
  if (!project) return null;
  // ADR-099: competition projects show the Solicitor round instead.
  if ((await db.solicitorCompetition.count({ where: { projectId } })) > 0) return null;
  const { isSolicitorStage } = await import("@/services/projects/solicitorCompetition");
  if (await isSolicitorStage(projectId)) return null;
  let role: SolicitorChoiceRole | null = null;
  if (viewer.role === Role.ADMIN) role = "ADMIN";
  else if (viewer.role === Role.AGENT && project.agentId === viewer.profileId)
    role = "AGENT";
  else if (viewer.role === Role.INVESTOR && project.leadInvestorId === viewer.profileId)
    role = "LEAD";
  else if (viewer.role === Role.INVESTOR && VISIBLE_TO_INVESTORS.includes(project.status))
    role = "INVESTOR";
  if (!role) return null;

  const appointment = await db.projectSolicitor.findFirst({
    where: { projectId, status: { in: LIVE } },
    select: {
      id: true,
      status: true,
      firm: true,
      conflictConfirmedAt: true,
      feeQuoteGBP: true,
      feeQuoteNote: true,
      appointedDirectlyReason: true,
      firmRecord: { select: { sraNumber: true } },
    },
  });
  const publicAppointment = appointment && {
    firm: appointment.firm,
    sraNumber: appointment.firmRecord.sraNumber,
    accepted: appointment.status === ProjectSolicitorStatus.ACTIVE,
  };
  if (role === "INVESTOR") {
    // Investors see the firm only: never the quote, declarations or notes.
    return {
      role,
      appointment: publicAppointment && {
        ...publicAppointment,
        conflictConfirmed: false,
        feeQuote: null,
        feeQuoteNote: null,
        appointedDirectly: null,
      },
      selection: null,
      firms: [],
      canChoose: false,
    };
  }

  const selection = await db.solicitorSelection.findFirst({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      leadHasLink: true,
      leadLinkNote: true,
      note: true,
      agentResponse: true,
      agentNote: true,
      agentRespondedAt: true,
      decisionNote: true,
      decidedAt: true,
      createdAt: true,
      firm: { select: { id: true, name: true, sraNumber: true, status: true } },
    },
  });
  const canChoose =
    role === "LEAD" &&
    !appointment &&
    selection?.status !== SolicitorSelectionStatus.PROPOSED &&
    !CLOSED_PROJECT.includes(project.status);
  return {
    role,
    appointment: publicAppointment && {
      ...publicAppointment,
      conflictConfirmed: appointment.conflictConfirmedAt !== null,
      feeQuote: pounds(appointment.feeQuoteGBP),
      feeQuoteNote: appointment.feeQuoteNote,
      appointedDirectly: appointment.appointedDirectlyReason,
    },
    selection,
    firms: canChoose ? await approvedFirms() : [],
    canChoose,
  };
}

/** The open choice the Admin can appoint from (for solicitors.ts). */
export async function openChoice(projectId: string) {
  return db.solicitorSelection.findFirst({
    where: { projectId, status: SolicitorSelectionStatus.PROPOSED },
    select: { id: true, firmId: true, agentResponse: true },
  });
}

/** Admin overview: open choices waiting to be appointed or decided. */
export async function choicesToAppoint() {
  const [count, oldest, conflicts] = await Promise.all([
    db.solicitorSelection.count({ where: { status: SolicitorSelectionStatus.PROPOSED } }),
    db.solicitorSelection.findFirst({
      where: { status: SolicitorSelectionStatus.PROPOSED },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    db.solicitorSelection.count({
      where: {
        status: SolicitorSelectionStatus.PROPOSED,
        agentResponse: SolicitorAgentResponse.CONFLICT,
      },
    }),
  ]);
  return { count, oldestAt: oldest?.createdAt ?? null, conflicts };
}

// ── Lead Investor ────────────────────────────────────────────────────────

/** The Lead Investor chooses an approved firm and declares any link to it. */
export async function proposeSolicitorFirm(
  lead: Actor,
  projectId: string,
  raw: unknown,
): Promise<ServiceResult<{ selectionId: string }>> {
  if (lead.role !== Role.INVESTOR) return bad("Only the Lead Investor chooses", 403);
  if (!z.uuid().safeParse(projectId).success) return bad("Project not found", 404);
  const parsed = proposeSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { title: true, status: true, agentId: true, leadInvestorId: true },
  });
  if (!project || project.leadInvestorId !== lead.profileId) {
    return bad("Only the project's Lead Investor chooses the firm", 403);
  }
  // ADR-099: Solicitors bid for projects whose Lead won the Lead competition.
  const { currentSolicitorRound } =
    await import("@/services/projects/solicitorCompetition");
  if (await currentSolicitorRound(projectId)) {
    return bad(
      "Solicitors bid for this project; PropLink appoints the best-ranked one",
      409,
    );
  }
  if (CLOSED_PROJECT.includes(project.status)) {
    return bad("This project has finished", 409);
  }
  const firm = await db.solicitorFirm.findUnique({
    where: { id: parsed.data.firmId },
    select: { name: true, status: true },
  });
  if (firm?.status !== SolicitorFirmStatus.APPROVED) {
    return bad("Choose an approved firm", 409);
  }
  const live = await db.projectSolicitor.count({
    where: { projectId, status: { in: LIVE } },
  });
  if (live > 0) return bad("The project already has a Solicitor", 409);
  const selectionId = randomUUID();
  try {
    await db.solicitorSelection.create({
      data: {
        id: selectionId,
        projectId,
        firmId: parsed.data.firmId,
        proposedBy: lead.profileId,
        leadHasLink: parsed.data.hasLink,
        leadLinkNote: parsed.data.linkNote,
        note: parsed.data.note,
      },
    });
  } catch (error) {
    const rule = refused(error);
    if (rule) return rule;
    throw error;
  }
  await writeAudit({
    actorUserId: lead.legacyUserId,
    action: "SOLICITOR_FIRM_CHOSEN",
    entity: "InvestorProject",
    entityId: projectId,
    meta: {
      selectionId,
      firmId: parsed.data.firmId,
      leadHasLink: parsed.data.hasLink,
      ...(parsed.data.linkNote ? { leadLinkNote: parsed.data.linkNote } : {}),
    },
  });
  await tell(
    project.agentId,
    "chosen",
    projectId,
    project.title,
    firm.name,
    PROJECT_PATH.agent,
  );
  return { ok: true, data: { selectionId } };
}

/** The Lead Investor withdraws their open choice (to choose again). */
export async function withdrawSolicitorChoice(
  lead: Actor,
  selectionId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (lead.role !== Role.INVESTOR) return bad("Only the Lead Investor", 403);
  if (!z.uuid().safeParse(selectionId).success) return bad("Choice not found", 404);
  const updated = await db.solicitorSelection.updateMany({
    where: {
      id: selectionId,
      proposedBy: lead.profileId,
      status: SolicitorSelectionStatus.PROPOSED,
    },
    data: {
      status: SolicitorSelectionStatus.WITHDRAWN,
      decidedAt: now,
      decidedBy: lead.profileId,
    },
  });
  if (updated.count === 0)
    return bad("There is no open choice of yours to withdraw", 409);
  const row = await db.solicitorSelection.findUniqueOrThrow({
    where: { id: selectionId },
    select: { projectId: true },
  });
  await writeAudit({
    actorUserId: lead.legacyUserId,
    action: "SOLICITOR_CHOICE_WITHDRAWN",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { selectionId },
  });
  return { ok: true };
}

// ── Agent ────────────────────────────────────────────────────────────────

/**
 * The Agent answers the open choice once: no link to the firm, or a
 * specific conflict (explained) for the Admin to decide. They cannot choose
 * or veto the firm.
 */
export async function answerSolicitorChoice(
  agent: Actor,
  selectionId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (agent.role !== Role.AGENT) return bad("Only the project's Agent", 403);
  if (!z.uuid().safeParse(selectionId).success) return bad("Choice not found", 404);
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
  const row = await db.solicitorSelection.findUnique({
    where: { id: selectionId },
    select: {
      projectId: true,
      proposedBy: true,
      firm: { select: { name: true } },
      project: { select: { agentId: true, title: true } },
    },
  });
  if (!row || row.project.agentId !== agent.profileId) {
    return bad("Choice not found", 404);
  }
  try {
    const updated = await db.solicitorSelection.updateMany({
      where: {
        id: selectionId,
        status: SolicitorSelectionStatus.PROPOSED,
        agentResponse: null,
      },
      data: {
        agentResponse: parsed.data.response,
        agentNote: parsed.data.note,
        agentRespondedAt: now,
        agentRespondedBy: agent.profileId,
      },
    });
    if (updated.count === 0) {
      return bad("This choice has already been answered or decided", 409);
    }
  } catch (error) {
    const rule = refused(error);
    if (rule) return rule;
    throw error;
  }
  await writeAudit({
    actorUserId: agent.legacyUserId,
    action:
      parsed.data.response === SolicitorAgentResponse.CONFLICT
        ? "SOLICITOR_CHOICE_CONFLICT_RAISED"
        : "SOLICITOR_CHOICE_NO_LINK",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { selectionId, ...(parsed.data.note ? { note: parsed.data.note } : {}) },
  });
  if (parsed.data.response === SolicitorAgentResponse.CONFLICT) {
    await tell(
      row.proposedBy,
      "conflict",
      row.projectId,
      row.project.title,
      row.firm.name,
      PROJECT_PATH.investor,
    );
  }
  return { ok: true };
}

// ── Admin ────────────────────────────────────────────────────────────────

/** The Admin turns down the open choice with a reason; the Lead chooses again. */
export async function rejectSolicitorChoice(
  admin: Actor,
  selectionId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (
    admin.role !== Role.ADMIN ||
    !(await hasAdminPermission(admin.profileId, "SOLICITOR_MANAGEMENT"))
  ) {
    return bad("You need the Solicitor management permission", 403);
  }
  if (!z.uuid().safeParse(selectionId).success) return bad("Choice not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const updated = await db.solicitorSelection.updateMany({
    where: { id: selectionId, status: SolicitorSelectionStatus.PROPOSED },
    data: {
      status: SolicitorSelectionStatus.REJECTED,
      decidedAt: now,
      decidedBy: admin.profileId,
      decisionNote: reason.data,
    },
  });
  if (updated.count === 0) return bad("This choice is no longer open", 409);
  const row = await db.solicitorSelection.findUniqueOrThrow({
    where: { id: selectionId },
    select: {
      projectId: true,
      proposedBy: true,
      firm: { select: { name: true } },
      project: { select: { title: true } },
    },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_CHOICE_REJECTED",
    entity: "InvestorProject",
    entityId: row.projectId,
    meta: { selectionId, reason: reason.data },
  });
  await tell(
    row.proposedBy,
    "rejected",
    row.projectId,
    row.project.title,
    row.firm.name,
    PROJECT_PATH.investor,
  );
  return { ok: true };
}

/** After an appointment from the choice: tell the Lead Investor and Agent. */
export async function announceAppointment(
  projectId: string,
  firmName: string,
): Promise<void> {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { title: true, agentId: true, leadInvestorId: true },
  });
  if (!project) return;
  await tell(
    project.leadInvestorId,
    "appointed",
    projectId,
    project.title,
    firmName,
    PROJECT_PATH.investor,
  );
  await tell(
    project.agentId,
    "appointed",
    projectId,
    project.title,
    firmName,
    PROJECT_PATH.agent,
  );
}
