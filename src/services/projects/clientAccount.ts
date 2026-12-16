import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  ClientPaymentKind,
  FundStatus,
  PledgeState,
  Role,
  SourceOfFundsStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import type { ServiceResult } from "@/services/landlord/listings";
import { poundsToPence } from "@/services/landlord/marketplace";
import { bad, databaseRule, type Actor } from "@/services/projects/common";
import { assertNoInvestmentPayments } from "@/services/projects/pledges";
import { latestFundStatuses, projectRelation } from "@/services/projects/works";

/**
 * The Solicitor's client-account view (Brief v3.0 §6; ADR-102). Tracking only:
 * nothing here moves or holds money. Funds in are the funds statuses the
 * Solicitor records per pledge (ADR-049). This file adds the source-of-funds
 * check per pledge and every payment out of the client account. Payments are
 * voided, never edited. The Solicitor and Admin see the whole account; each
 * party sees only their own check and the payments made to them.
 */

const uuid = z.uuid();
const ZERO = BigInt(0);
/** Pledges the account can hold money for: live, or released after funds came in. */
const ACCOUNT_PLEDGES: PledgeState[] = [
  PledgeState.PLEDGED,
  PledgeState.BINDING,
  PledgeState.RELEASED,
];

const note = (max: number, label: string) =>
  z
    .string()
    .optional()
    .transform((value) =>
      (value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " ").trim(),
    )
    .pipe(z.string().max(max, `Keep the ${label} under ${max} characters`))
    .transform((value) => (value.length >= 2 ? value : null));

export const PAYMENT_KIND_LABEL: Record<ClientPaymentKind, string> = {
  CAPITAL_RETURN: "Capital returned",
  PROFIT_SHARE: "Profit share",
  LANDLORD_PRICE: "Landlord's agreed price",
  AGENT_FEE: "Agent's sales fee",
  WORKS_COSTS: "Works and costs",
  SOLICITOR_FEE: "Solicitor's fee",
  PLATFORM_FEE: "PropLink platform fee",
  OTHER: "Other",
};

export const SOURCE_OF_FUNDS_LABEL: Record<SourceOfFundsStatus, string> = {
  IN_PROGRESS: "Source-of-funds check in progress",
  PASSED: "Source-of-funds check passed",
  FAILED: "Source-of-funds check failed",
};

// ── Source-of-funds checks ──────────────────────────────────────────────

const checkSchema = z.object({
  status: z.enum(SourceOfFundsStatus, { error: "Choose a result" }),
  note: note(500, "note"),
});

/** The Solicitor records the source-of-funds check on a pledge (Brief §6, §8). */
export async function recordSourceOfFundsCheck(
  solicitor: Actor,
  pledgeId: string,
  raw: unknown,
): Promise<ServiceResult> {
  assertNoInvestmentPayments();
  if (!uuid.safeParse(pledgeId).success) return bad("Pledge not found", 404);
  const pledge = await db.projectPledge.findUnique({
    where: { id: pledgeId },
    select: { projectId: true },
  });
  if (!pledge || (await projectRelation(solicitor, pledge.projectId)) !== "SOLICITOR") {
    return bad("Pledge not found", 404);
  }
  const parsed = checkSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the details");
  if (parsed.data.status === SourceOfFundsStatus.FAILED && !parsed.data.note) {
    return bad("Say why the check failed");
  }
  try {
    await db.projectSourceOfFundsCheck.create({
      data: {
        id: randomUUID(),
        projectId: pledge.projectId,
        pledgeId,
        status: parsed.data.status,
        note: parsed.data.note,
        recordedBy: solicitor.profileId,
      },
    });
  } catch (error) {
    const rule = databaseRule(error);
    if (rule) return bad(rule.message, 409);
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "PROJECT_SOURCE_OF_FUNDS",
    entity: "InvestorProject",
    entityId: pledge.projectId,
    meta: { pledgeId, status: parsed.data.status },
  });
  return { ok: true };
}

// ── Payments out ────────────────────────────────────────────────────────

const paymentSchema = z
  .object({
    kind: z.enum(ClientPaymentKind, { error: "Choose what the payment was" }),
    payeeId: z
      .string()
      .optional()
      .transform((value) => (value ? value : null))
      .pipe(z.uuid({ error: "Choose who was paid" }).nullable()),
    payeeName: note(200, "payee's name"),
    amount: z.unknown().transform((raw, ctx): bigint => {
      const pence = poundsToPence(raw);
      if (pence === null || pence <= ZERO) {
        ctx.addIssue({ code: "custom", message: "Amount: enter pounds" });
        return z.NEVER;
      }
      return pence;
    }),
    paidOn: z
      .string({ error: "Date paid: pick a date" })
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Date paid: pick a date")
      .transform((value) => new Date(`${value}T00:00:00.000Z`)),
    reference: note(300, "reference"),
  })
  .refine((value) => (value.payeeId === null) !== (value.payeeName === null), {
    message: "Choose a party, or name the payee if they are not on the project",
  });

/** The Solicitor records a payment out of their client account. */
export async function recordClientPayment(
  solicitor: Actor,
  projectId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ paymentId: string }>> {
  assertNoInvestmentPayments();
  if ((await projectRelation(solicitor, projectId)) !== "SOLICITOR") {
    return bad("Project not found", 404);
  }
  const parsed = paymentSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the payment");
  // A day's grace for time zones; a payment is recorded once made.
  if (parsed.data.paidOn.getTime() > now.getTime() + 24 * 60 * 60 * 1000) {
    return bad("Record a payment once it has been made");
  }
  const paymentId = randomUUID();
  try {
    await db.projectClientPayment.create({
      data: {
        id: paymentId,
        projectId,
        kind: parsed.data.kind,
        payeeId: parsed.data.payeeId,
        payeeName: parsed.data.payeeName,
        amountGBP: parsed.data.amount,
        paidOn: parsed.data.paidOn,
        reference: parsed.data.reference,
        recordedBy: solicitor.profileId,
      },
    });
  } catch (error) {
    const rule = databaseRule(error);
    if (rule) return bad(rule.message, 409);
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "PROJECT_CLIENT_PAYMENT",
    entity: "InvestorProject",
    entityId: projectId,
    meta: { paymentId, kind: parsed.data.kind, amountGBP: parsed.data.amount.toString() },
  });
  return { ok: true, data: { paymentId } };
}

/** The Solicitor voids a payment recorded by mistake, with a reason. */
export async function voidClientPayment(
  solicitor: Actor,
  paymentId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!uuid.safeParse(paymentId).success) return bad("Payment not found", 404);
  const payment = await db.projectClientPayment.findUnique({
    where: { id: paymentId },
    select: { projectId: true, voidedAt: true },
  });
  if (!payment || (await projectRelation(solicitor, payment.projectId)) !== "SOLICITOR") {
    return bad("Payment not found", 404);
  }
  if (payment.voidedAt) return bad("This payment was already voided", 409);
  const reason = note(300, "reason").safeParse(rawReason);
  if (!reason.success || !reason.data || reason.data.length < 3) {
    return bad("Say why the payment is voided");
  }
  try {
    await db.projectClientPayment.update({
      where: { id: paymentId },
      data: { voidedAt: now, voidedBy: solicitor.profileId, voidReason: reason.data },
    });
  } catch (error) {
    const rule = databaseRule(error);
    if (rule) return bad(rule.message, 409);
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "PROJECT_CLIENT_PAYMENT_VOIDED",
    entity: "InvestorProject",
    entityId: payment.projectId,
    meta: { paymentId },
  });
  return { ok: true };
}

// ── Views ───────────────────────────────────────────────────────────────

async function latestChecks(projectId: string) {
  const rows = await db.projectSourceOfFundsCheck.findMany({
    where: { projectId },
    orderBy: { recordedAt: "desc" },
    select: { pledgeId: true, status: true, note: true, recordedAt: true },
  });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) if (!latest.has(row.pledgeId)) latest.set(row.pledgeId, row);
  return latest;
}

const paymentSelect = {
  id: true,
  kind: true,
  payeeId: true,
  payeeName: true,
  amountGBP: true,
  paidOn: true,
  reference: true,
  createdAt: true,
  voidedAt: true,
  voidReason: true,
  payee: { select: { name: true } },
} as const;

/** What the client account received for a pledge, from the latest funds status. */
function receivedFor(
  status: { status: FundStatus; receivedGBP: bigint | null } | undefined,
  pledged: bigint,
): bigint {
  if (!status) return ZERO;
  if (status.status === FundStatus.RECEIVED) return status.receivedGBP ?? pledged;
  if (status.status === FundStatus.PART_RECEIVED) return status.receivedGBP ?? ZERO;
  return ZERO;
}

/**
 * The whole client account, for the project's Solicitor (also after the
 * workspace closes) and Admin; null for anyone else.
 */
export async function clientAccountView(viewer: Actor, projectId: string) {
  const relation = await projectRelation(viewer, projectId, { read: true });
  if (relation !== "SOLICITOR" && relation !== "ADMIN") return null;
  const [pledges, funds, checks, payments] = await Promise.all([
    db.projectPledge.findMany({
      where: {
        projectId,
        status: { in: ACCOUNT_PLEDGES },
      },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        amountGBP: true,
        investorId: true,
        investor: { select: { name: true } },
      },
    }),
    latestFundStatuses(projectId),
    latestChecks(projectId),
    db.projectClientPayment.findMany({
      where: { projectId },
      orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }],
      select: paymentSelect,
    }),
  ]);
  const rows = pledges.map((pledge) => {
    const fund = funds.get(pledge.id);
    const check = checks.get(pledge.id);
    const received = receivedFor(fund, pledge.amountGBP);
    return {
      pledgeId: pledge.id,
      investorId: pledge.investorId,
      investor: pledge.investor.name ?? "Investor",
      pledgedGBP: pledge.amountGBP,
      fundStatus: fund?.status ?? null,
      receivedGBP: received,
      sourceOfFunds: check
        ? { status: check.status, note: check.note, recordedAt: check.recordedAt }
        : null,
      // Brief §6: money is held only after a full source-of-funds check.
      receivedBeforeCheck:
        received > ZERO && check?.status !== SourceOfFundsStatus.PASSED,
    };
  });
  const live = payments.filter((payment) => !payment.voidedAt);
  const inGBP = rows.reduce((sum, row) => sum + row.receivedGBP, ZERO);
  const outGBP = live.reduce((sum, payment) => sum + payment.amountGBP, ZERO);
  return {
    pledges: rows,
    payments: payments.map((payment) => ({
      ...payment,
      payee: payment.payee?.name ?? payment.payeeName ?? "—",
    })),
    totals: { inGBP, outGBP, heldGBP: inGBP - outGBP },
  };
}

export type ClientAccountView = NonNullable<
  Awaited<ReturnType<typeof clientAccountView>>
>;

/**
 * A party's own part of the client account: their source-of-funds check (an
 * investor) and the payments made to them. Null for anyone not on the project.
 */
export async function myClientAccount(viewer: Actor, projectId: string) {
  if (viewer.role === Role.SOLICITOR || viewer.role === Role.ADMIN) return null;
  const relation = await projectRelation(viewer, projectId);
  if (!relation) return null;
  const [pledge, payments] = await Promise.all([
    relation === "LEAD" || relation === "INVESTOR"
      ? db.projectPledge.findFirst({
          where: {
            projectId,
            investorId: viewer.profileId,
            status: { in: ACCOUNT_PLEDGES },
          },
          select: { id: true },
        })
      : Promise.resolve(null),
    db.projectClientPayment.findMany({
      where: { projectId, payeeId: viewer.profileId, voidedAt: null },
      orderBy: { paidOn: "asc" },
      select: { id: true, kind: true, amountGBP: true, paidOn: true, reference: true },
    }),
  ]);
  const check = pledge
    ? await db.projectSourceOfFundsCheck.findFirst({
        where: { pledgeId: pledge.id },
        orderBy: { recordedAt: "desc" },
        select: { status: true, recordedAt: true },
      })
    : null;
  if (!check && payments.length === 0) return null;
  return { sourceOfFunds: check, payments };
}

/** Parties a payment can be made to: the project's Landlord, Agent, Lead and investors. */
export async function clientPayees(projectId: string) {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: {
      agent: { select: { id: true, name: true } },
      lead: { select: { id: true, name: true } },
      listing: { select: { owner: { select: { id: true, name: true } } } },
      pledges: {
        where: {
          status: { in: ACCOUNT_PLEDGES },
        },
        select: { investor: { select: { id: true, name: true } } },
      },
    },
  });
  if (!project) return [];
  const people = new Map<string, string>();
  const add = (person: { id: string; name: string | null } | null, role: string) => {
    if (person && !people.has(person.id)) {
      people.set(person.id, `${person.name ?? "Member"} · ${role}`);
    }
  };
  add(project.listing.owner, "Landlord");
  add(project.agent, "Agent");
  add(project.lead, "Lead Investor");
  for (const pledge of project.pledges) add(pledge.investor, "Co-Investor");
  return [...people].map(([id, label]) => ({ id, label }));
}
