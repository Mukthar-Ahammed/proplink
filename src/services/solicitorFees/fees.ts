import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { areSolicitorFeePaymentsEnabled, getServerEnv } from "@/env";
import {
  InvestorProjectStatus,
  LegalPaymentKind,
  LegalPaymentStatus,
  ProjectSolicitorStatus,
  Role,
  SolicitorFirmStatus,
  SolicitorInvoiceKind,
  SolicitorInvoiceStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import { BillingUnavailableError, getBillingProvider } from "@/services/billing";
import {
  bad,
  databaseRule,
  poundsToPence,
  type Actor,
  type ServiceResult,
} from "@/services/projects/common";
import { notifyFee, paths } from "@/services/solicitorFees/notify";

/**
 * Solicitor fees (ADR-087, OD-44). Industry practice for a UK purchase:
 *  - fees the firm has invoiced (engagement fee at instruction, searches and
 *    other disbursements, abortive fees) are office money, so the Lead
 *    Investor may pay them by card in PropLink. The charge is made on behalf
 *    of the firm and the whole amount goes to the firm's own Stripe account;
 *    PropLink takes nothing (OD-41: no referral fees);
 *  - client money (the exchange deposit, the completion money) must go to
 *    the firm's client account by bank transfer. PropLink only records what
 *    is due and the Lead Investor's confirmation that they paid it, with the
 *    standard warning to confirm bank details by phone.
 * The Lead Investor pays every fee (no split across investors). Card
 * payments stay off until SOLICITOR_FEE_PAYMENTS_ENABLED is set. Every step
 * is audited and the database enforces each rule again.
 */

const CLOSED: InvestorProjectStatus[] = [
  InvestorProjectStatus.SOLD,
  InvestorProjectStatus.CLOSED,
];
/** Stripe's shortest Checkout lifetime; an open Checkout blocks voiding. */
export const CHECKOUT_MINUTES = 30;
const CHECKOUT_MS = CHECKOUT_MINUTES * 60 * 1000;

export const DEFAULT_FEE_SETTINGS = {
  maxEngagementFeeGBP: BigInt(50000),
  maxCardPaymentGBP: BigInt(500000),
};

export const INVOICE_KIND_LABEL: Record<SolicitorInvoiceKind, string> = {
  ENGAGEMENT: "Engagement fee",
  DISBURSEMENT: "Searches and disbursements",
  ABORTIVE: "Abortive fees",
};

export const LEGAL_PAYMENT_LABEL: Record<LegalPaymentKind, string> = {
  DEPOSIT: "Exchange deposit",
  COMPLETION: "Completion money",
};

const uuid = z.uuid();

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

const pence = (message: string) =>
  z.unknown().transform((raw, ctx): bigint => {
    const value = poundsToPence(raw);
    if (value === null || value < BigInt(100)) {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    return value;
  });

export const invoiceSchema = z
  .object({
    kind: z.enum(SolicitorInvoiceKind, { error: "Choose what the invoice is for" }),
    reference: text(1, 60, "Enter your invoice number"),
    description: text(3, 300, "Describe what the invoice covers").refine(
      (value) => !looksLikeBankDetails(value),
      "Leave bank details out: card payments go to your firm automatically",
    ),
    amount: pence("Amount: enter pounds (at least £1)"),
  })
  .strict();

export const legalPaymentSchema = z
  .object({
    kind: z.enum(LegalPaymentKind, { error: "Choose deposit or completion" }),
    amount: pence("Amount: enter pounds"),
    dueOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date it is due")
      .transform((value) => new Date(`${value}T00:00:00.000Z`)),
    note: z
      .string()
      .optional()
      .transform((value) => (value ? clean(value) : ""))
      .pipe(z.union([z.literal(""), z.string().min(3, "Note is too short").max(500)]))
      .refine((value) => !looksLikeBankDetails(value), {
        message:
          "Leave bank details out: the Lead Investor confirms them with your firm by phone",
      })
      .transform((value) => value || null),
  })
  .strict();

/**
 * Bank details never travel through PropLink (the standard defence against
 * payment-redirection fraud): a sort code, account number or IBAN is refused.
 */
export function looksLikeBankDetails(value: string): boolean {
  return (
    /\b\d{2}[-\s]\d{2}[-\s]\d{2}\b/.test(value) ||
    /\b\d{8}\b/.test(value) ||
    /\bGB\d{2}\s?[A-Z]{4}/i.test(value) ||
    /\b(sort\s*code|account\s*(no|number)|iban)\b/i.test(value)
  );
}

const reasonSchema = text(3, 500, "Give a short reason");

function refused(error: unknown): ServiceResult<never> | null {
  const rule = databaseRule(error);
  if (!rule) return null;
  if (rule.code === "23505") {
    return bad("There is already an open one of these for this project", 409);
  }
  if (/card payment limit|above the limit/.test(rule.message)) {
    return bad("The amount is above PropLink's card payment limit", 409);
  }
  if (/take card payments/.test(rule.message)) {
    return bad("Set up card payments for your firm first", 409);
  }
  if (/live projects/.test(rule.message)) return bad("This project has finished", 409);
  return bad("That is not allowed here", 409);
}

const origin = () => getServerEnv().APP_ORIGIN ?? "http://localhost:3000";

// ── Settings ─────────────────────────────────────────────────────────────

export async function getFeeSettings() {
  const row = await db.solicitorFeeSettings.findUnique({ where: { id: 1 } });
  return row
    ? {
        maxEngagementFeeGBP: row.maxEngagementFeeGBP,
        maxCardPaymentGBP: row.maxCardPaymentGBP,
      }
    : DEFAULT_FEE_SETTINGS;
}

const settingsSchema = z
  .object({
    maxEngagementFee: pence("Engagement fee limit: enter pounds"),
    maxCardPayment: pence("Card payment limit: enter pounds"),
  })
  .strict()
  .refine(
    (value) =>
      value.maxEngagementFee >= BigInt(1000) &&
      value.maxEngagementFee <= BigInt(500000) &&
      value.maxCardPayment >= BigInt(1000) &&
      value.maxCardPayment <= BigInt(2500000),
    "Engagement fee limit £10 to £5,000; card payment limit £10 to £25,000",
  )
  .refine(
    (value) => value.maxEngagementFee <= value.maxCardPayment,
    "The engagement fee limit cannot be above the card payment limit",
  );

/** The Admin sets the card payment limits (Solicitor management permission). */
export async function updateFeeSettings(
  admin: Actor,
  raw: unknown,
): Promise<ServiceResult> {
  if (!(await isSolicitorAdmin(admin))) {
    return bad("You need the Solicitor management permission", 403);
  }
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the limits");
  const data = {
    maxEngagementFeeGBP: parsed.data.maxEngagementFee,
    maxCardPaymentGBP: parsed.data.maxCardPayment,
    updatedBy: admin.profileId,
  };
  await db.solicitorFeeSettings.upsert({
    where: { id: 1 },
    create: { id: 1, ...data },
    update: data,
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_FEE_SETTINGS_UPDATED",
    entity: "SolicitorFeeSettings",
    entityId: "1",
    meta: {
      maxEngagementFeeGBP: data.maxEngagementFeeGBP.toString(),
      maxCardPaymentGBP: data.maxCardPaymentGBP.toString(),
    },
  });
  return { ok: true };
}

async function isSolicitorAdmin(actor: Actor) {
  return (
    actor.role === Role.ADMIN &&
    (await hasAdminPermission(actor.profileId, "SOLICITOR_MANAGEMENT"))
  );
}

/** The viewer's own ACTIVE appointment on this project (Solicitors only). */
async function ownAppointment(solicitor: Actor, projectId: string) {
  if (solicitor.role !== Role.SOLICITOR || !uuid.safeParse(projectId).success) {
    return null;
  }
  return db.projectSolicitor.findFirst({
    where: {
      projectId,
      profileId: solicitor.profileId,
      status: ProjectSolicitorStatus.ACTIVE,
    },
    select: {
      id: true,
      firmId: true,
      firmRecord: {
        select: {
          id: true,
          name: true,
          status: true,
          contactEmail: true,
          payoutAccountId: true,
          payoutsEnabled: true,
        },
      },
      project: { select: { title: true, status: true, leadInvestorId: true } },
    },
  });
}

// ── Reading ──────────────────────────────────────────────────────────────

export type SolicitorFeesRole = "SOLICITOR" | "LEAD" | "ADMIN";

/**
 * What each party sees of the project's solicitor fees. The Solicitor, the
 * Lead Investor (who pays) and the Admin see invoices and tracked payments;
 * everyone else sees nothing here (paid fees reach investors as legal fees
 * project costs). Null when the viewer has no part in it.
 */
export async function solicitorFeesView(viewer: Actor, projectId: string) {
  if (!uuid.safeParse(projectId).success) return null;
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: { id: true, status: true, leadInvestorId: true },
  });
  if (!project) return null;
  let role: SolicitorFeesRole | null = null;
  if (viewer.role === Role.ADMIN) role = "ADMIN";
  else if (viewer.role === Role.INVESTOR && project.leadInvestorId === viewer.profileId)
    role = "LEAD";
  else if (viewer.role === Role.SOLICITOR && (await ownAppointment(viewer, projectId)))
    role = "SOLICITOR";
  if (!role) return null;

  const [appointment, invoices, payments, settings] = await Promise.all([
    db.projectSolicitor.findFirst({
      where: { projectId, status: ProjectSolicitorStatus.ACTIVE },
      select: {
        id: true,
        firmRecord: {
          select: { name: true, status: true, payoutsEnabled: true, sraNumber: true },
        },
      },
    }),
    db.solicitorInvoice.findMany({
      where: { projectId },
      orderBy: { issuedAt: "desc" },
      select: {
        id: true,
        kind: true,
        reference: true,
        description: true,
        amountGBP: true,
        status: true,
        issuedAt: true,
        checkoutStartedAt: true,
        paidAt: true,
        voidedAt: true,
        voidReason: true,
        refundedAt: true,
        refundReason: true,
        firm: { select: { name: true } },
      },
    }),
    db.projectLegalPayment.findMany({
      where: { projectId },
      orderBy: { recordedAt: "desc" },
      select: {
        id: true,
        kind: true,
        amountGBP: true,
        dueOn: true,
        note: true,
        status: true,
        recordedAt: true,
        confirmedAt: true,
        cancelledAt: true,
        cancelReason: true,
      },
    }),
    getFeeSettings(),
  ]);
  const cardPayments = areSolicitorFeePaymentsEnabled();
  const live = !CLOSED.includes(project.status);
  const firm = appointment?.firmRecord ?? null;
  const firmReady = firm?.status === SolicitorFirmStatus.APPROVED && firm.payoutsEnabled;
  return {
    role,
    cardPayments,
    live,
    firm,
    settings,
    invoices,
    payments,
    canIssue: role === "SOLICITOR" && cardPayments && live && firmReady,
    canSetUpPayouts:
      role === "SOLICITOR" && cardPayments && live && !firm?.payoutsEnabled,
    canRecordPayments: role === "SOLICITOR" && live,
    canPay: role === "LEAD" && cardPayments && live && firmReady,
    canRefund: role === "ADMIN" && (await isSolicitorAdmin(viewer)),
  };
}

// ── The firm's payment account (Stripe Connect) ─────────────────────────

/**
 * The project's Solicitor starts (or resumes) their firm's card payment
 * set-up and gets the provider's hosted set-up link. One account per firm,
 * shared by its Solicitors.
 */
export async function startPayoutSetup(
  solicitor: Actor,
  projectId: string,
): Promise<ServiceResult<{ url: string }>> {
  if (!areSolicitorFeePaymentsEnabled()) return bad("Card payments are not on yet", 409);
  const appointment = await ownAppointment(solicitor, projectId);
  if (!appointment) return bad("Project not found", 404);
  const firm = appointment.firmRecord;
  if (firm.status !== SolicitorFirmStatus.APPROVED) {
    return bad("Your firm is not approved at the moment", 409);
  }
  const provider = getBillingProvider();
  try {
    let accountId = firm.payoutAccountId;
    if (!accountId) {
      const me = await db.profile.findUnique({
        where: { id: solicitor.profileId },
        select: { legacyUser: { select: { email: true } } },
      });
      const email = firm.contactEmail ?? me?.legacyUser?.email;
      if (!email) return bad("Add a contact email for your firm first", 409);
      ({ accountId } = await provider.createPayoutAccount({
        firmId: firm.id,
        firmName: firm.name,
        email,
      }));
      // Only the first set-up stores an account; a racing second one keeps the first.
      const stored = await db.solicitorFirm.updateMany({
        where: { id: firm.id, payoutAccountId: null },
        data: { payoutAccountId: accountId },
      });
      if (stored.count === 0) {
        const current = await db.solicitorFirm.findUniqueOrThrow({
          where: { id: firm.id },
          select: { payoutAccountId: true },
        });
        accountId = current.payoutAccountId ?? accountId;
      } else {
        await writeAudit({
          actorUserId: solicitor.legacyUserId,
          action: "SOLICITOR_FIRM_PAYOUT_ACCOUNT_CREATED",
          entity: "SolicitorFirm",
          entityId: firm.id,
          meta: { projectId },
        });
      }
    }
    const back = `${origin()}/solicitor/payout-setup?project=${projectId}`;
    const link = await provider.createPayoutOnboardingLink({
      accountId,
      refreshUrl: back,
      returnUrl: `${back}&step=return`,
    });
    return { ok: true, data: { url: link.url } };
  } catch (error) {
    if (error instanceof BillingUnavailableError) {
      return bad("The payment provider is unavailable; try again shortly", 503);
    }
    throw error;
  }
}

/** Asks the provider whether the firm can take card payments yet, and stores it. */
export async function refreshFirmPayouts(
  firmId: string,
  now: Date = new Date(),
): Promise<{ payoutsEnabled: boolean } | null> {
  const firm = await db.solicitorFirm.findUnique({
    where: { id: firmId },
    select: { payoutAccountId: true, payoutsEnabled: true },
  });
  if (!firm?.payoutAccountId) return null;
  const { payoutsEnabled } = await getBillingProvider().getPayoutAccountStatus(
    firm.payoutAccountId,
  );
  await db.solicitorFirm.update({
    where: { id: firmId },
    data: { payoutsEnabled, payoutsCheckedAt: now },
  });
  return { payoutsEnabled };
}

/** After the hosted set-up: the Solicitor's firm status is refreshed. */
export async function finishPayoutSetup(
  solicitor: Actor,
  projectId: string,
): Promise<ServiceResult<{ payoutsEnabled: boolean }>> {
  const appointment = await ownAppointment(solicitor, projectId);
  if (!appointment) return bad("Project not found", 404);
  try {
    const status = await refreshFirmPayouts(appointment.firmId);
    if (!status) return bad("Start the set-up first", 409);
    if (status.payoutsEnabled) {
      await writeAudit({
        actorUserId: solicitor.legacyUserId,
        action: "SOLICITOR_FIRM_PAYOUTS_READY",
        entity: "SolicitorFirm",
        entityId: appointment.firmId,
        meta: { projectId },
      });
    }
    return { ok: true, data: status };
  } catch (error) {
    if (error instanceof BillingUnavailableError) {
      return bad("The payment provider is unavailable; try again shortly", 503);
    }
    throw error;
  }
}

// ── Solicitor: invoices ──────────────────────────────────────────────────

/** The project's Solicitor issues an invoice the Lead Investor can pay by card. */
export async function issueInvoice(
  solicitor: Actor,
  projectId: string,
  raw: unknown,
): Promise<ServiceResult<{ invoiceId: string }>> {
  if (!areSolicitorFeePaymentsEnabled()) return bad("Card payments are not on yet", 409);
  const appointment = await ownAppointment(solicitor, projectId);
  if (!appointment) return bad("Project not found", 404);
  const parsed = invoiceSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the invoice");
  if (CLOSED.includes(appointment.project.status)) {
    return bad("This project has finished", 409);
  }
  if (!appointment.firmRecord.payoutsEnabled) {
    return bad("Set up card payments for your firm first", 409);
  }
  const settings = await getFeeSettings();
  if (parsed.data.amount > settings.maxCardPaymentGBP) {
    return bad("The amount is above PropLink's card payment limit", 409);
  }
  if (
    parsed.data.kind === SolicitorInvoiceKind.ENGAGEMENT &&
    parsed.data.amount > settings.maxEngagementFeeGBP
  ) {
    return bad("The engagement fee is above PropLink's limit", 409);
  }
  const invoiceId = randomUUID();
  try {
    await db.solicitorInvoice.create({
      data: {
        id: invoiceId,
        projectId,
        appointmentId: appointment.id,
        firmId: appointment.firmId,
        kind: parsed.data.kind,
        reference: parsed.data.reference,
        description: parsed.data.description,
        amountGBP: parsed.data.amount,
        issuedBy: solicitor.profileId,
      },
    });
  } catch (error) {
    const rule = refused(error);
    if (rule) {
      return rule.status === 409 && /already/.test(rule.error)
        ? bad("There is already an engagement fee for this appointment", 409)
        : rule;
    }
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "SOLICITOR_INVOICE_ISSUED",
    entity: "InvestorProject",
    entityId: projectId,
    meta: {
      invoiceId,
      kind: parsed.data.kind,
      reference: parsed.data.reference,
      amountGBP: parsed.data.amount.toString(),
    },
  });
  await notifyFee(
    appointment.project.leadInvestorId,
    "invoice_issued",
    projectId,
    appointment.project.title,
    paths.investor,
  );
  return { ok: true, data: { invoiceId } };
}

/**
 * The issuing Solicitor (or an Admin) cancels an unpaid invoice. Refused
 * while a Checkout for it may still be open, so it cannot be paid after.
 */
export async function voidInvoice(
  actor: Actor,
  invoiceId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!uuid.safeParse(invoiceId).success) return bad("Invoice not found", 404);
  const invoice = await db.solicitorInvoice.findUnique({
    where: { id: invoiceId },
    select: {
      projectId: true,
      issuedBy: true,
      status: true,
      checkoutStartedAt: true,
      project: { select: { title: true, leadInvestorId: true } },
    },
  });
  const allowed =
    invoice &&
    ((actor.role === Role.SOLICITOR && invoice.issuedBy === actor.profileId) ||
      (await isSolicitorAdmin(actor)));
  if (!invoice || !allowed) return bad("Invoice not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  if (invoice.status !== SolicitorInvoiceStatus.ISSUED) {
    return bad("Only an unpaid invoice can be cancelled", 409);
  }
  if (
    invoice.checkoutStartedAt &&
    now.getTime() - invoice.checkoutStartedAt.getTime() < CHECKOUT_MS
  ) {
    return bad(
      `The Lead Investor may be paying it now; try again in ${CHECKOUT_MINUTES} minutes`,
      409,
    );
  }
  const updated = await db.solicitorInvoice.updateMany({
    where: { id: invoiceId, status: SolicitorInvoiceStatus.ISSUED },
    data: {
      status: SolicitorInvoiceStatus.VOID,
      voidedAt: now,
      voidedBy: actor.profileId,
      voidReason: reason.data,
    },
  });
  if (updated.count === 0) return bad("Only an unpaid invoice can be cancelled", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "SOLICITOR_INVOICE_VOIDED",
    entity: "InvestorProject",
    entityId: invoice.projectId,
    meta: { invoiceId, reason: reason.data },
  });
  await notifyFee(
    invoice.project.leadInvestorId,
    "invoice_voided",
    invoice.projectId,
    invoice.project.title,
    paths.investor,
  );
  return { ok: true };
}

// ── Lead Investor: paying an invoice ────────────────────────────────────

/**
 * The Lead Investor opens a hosted Checkout for one unpaid invoice. The
 * invoice is marked paid only by the provider's verified webhook.
 */
export async function startInvoiceCheckout(
  lead: Actor,
  invoiceId: string,
  now: Date = new Date(),
): Promise<ServiceResult<{ url: string }>> {
  if (!areSolicitorFeePaymentsEnabled()) return bad("Card payments are not on yet", 409);
  if (lead.role !== Role.INVESTOR) return bad("Only the Lead Investor pays", 403);
  if (!uuid.safeParse(invoiceId).success) return bad("Invoice not found", 404);
  const invoice = await db.solicitorInvoice.findUnique({
    where: { id: invoiceId },
    select: {
      projectId: true,
      kind: true,
      reference: true,
      amountGBP: true,
      status: true,
      appointment: { select: { status: true } },
      firm: {
        select: { name: true, status: true, payoutAccountId: true, payoutsEnabled: true },
      },
      project: { select: { status: true, leadInvestorId: true } },
    },
  });
  if (!invoice || invoice.project.leadInvestorId !== lead.profileId) {
    return bad("Invoice not found", 404);
  }
  if (invoice.status !== SolicitorInvoiceStatus.ISSUED) {
    return bad("This invoice is not open for payment", 409);
  }
  if (CLOSED.includes(invoice.project.status))
    return bad("This project has finished", 409);
  if (invoice.appointment.status !== ProjectSolicitorStatus.ACTIVE) {
    return bad("The solicitor is no longer acting on this project", 409);
  }
  const firm = invoice.firm;
  if (
    firm.status !== SolicitorFirmStatus.APPROVED ||
    !firm.payoutsEnabled ||
    !firm.payoutAccountId
  ) {
    return bad("The firm cannot take card payments at the moment", 409);
  }
  const me = await db.profile.findUnique({
    where: { id: lead.profileId },
    select: { legacyUser: { select: { email: true } } },
  });
  const email = me?.legacyUser?.email;
  if (!email) return bad("Add an email address to your account first", 409);
  const back = `${origin()}/investor/projects/${invoice.projectId}`;
  try {
    const session = await getBillingProvider().createFeeCheckoutSession({
      invoiceId,
      projectId: invoice.projectId,
      payerProfileId: lead.profileId,
      payerEmail: email,
      amountPence: Number(invoice.amountGBP),
      description: `${firm.name}: ${INVOICE_KIND_LABEL[invoice.kind]} (invoice ${invoice.reference})`,
      destinationAccountId: firm.payoutAccountId,
      successUrl: `${back}?fee=paid`,
      cancelUrl: `${back}?fee=cancelled`,
      expiresAt: new Date(now.getTime() + CHECKOUT_MS + 60_000),
    });
    const updated = await db.solicitorInvoice.updateMany({
      where: { id: invoiceId, status: SolicitorInvoiceStatus.ISSUED },
      data: { checkoutSessionId: session.sessionId, checkoutStartedAt: now },
    });
    if (updated.count === 0) return bad("This invoice is not open for payment", 409);
    await writeAudit({
      actorUserId: lead.legacyUserId,
      action: "SOLICITOR_INVOICE_CHECKOUT_STARTED",
      entity: "InvestorProject",
      entityId: invoice.projectId,
      meta: { invoiceId },
    });
    return { ok: true, data: { url: session.url } };
  } catch (error) {
    if (error instanceof BillingUnavailableError) {
      return bad("The payment provider is unavailable; try again shortly", 503);
    }
    throw error;
  }
}

// ── Admin: refunds ──────────────────────────────────────────────────────

/**
 * The Admin refunds a paid invoice in full, with a reason. The provider
 * takes the money back from the firm; the legal fees cost is voided.
 */
export async function refundInvoice(
  admin: Actor,
  invoiceId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await isSolicitorAdmin(admin))) {
    return bad("You need the Solicitor management permission", 403);
  }
  if (!uuid.safeParse(invoiceId).success) return bad("Invoice not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const invoice = await db.solicitorInvoice.findUnique({
    where: { id: invoiceId },
    select: {
      projectId: true,
      status: true,
      paymentRef: true,
      costId: true,
      issuedBy: true,
      project: { select: { title: true, leadInvestorId: true } },
    },
  });
  if (!invoice) return bad("Invoice not found", 404);
  if (invoice.status !== SolicitorInvoiceStatus.PAID || !invoice.paymentRef) {
    return bad("Only a paid invoice can be refunded", 409);
  }
  let refundRef: string;
  try {
    ({ refundRef } = await getBillingProvider().refundFeePayment({
      paymentRef: invoice.paymentRef,
      invoiceId,
    }));
  } catch (error) {
    if (error instanceof BillingUnavailableError) {
      return bad("The payment provider is unavailable; try again shortly", 503);
    }
    throw error;
  }
  const done = await db.$transaction(async (tx) => {
    const updated = await tx.solicitorInvoice.updateMany({
      where: { id: invoiceId, status: SolicitorInvoiceStatus.PAID },
      data: {
        status: SolicitorInvoiceStatus.REFUNDED,
        refundRef,
        refundedAt: now,
        refundedBy: admin.profileId,
        refundReason: reason.data,
      },
    });
    if (updated.count === 0) return false;
    if (invoice.costId) {
      await tx.projectCost.updateMany({
        where: { id: invoice.costId, voidedAt: null },
        data: {
          voidedAt: now,
          voidedBy: admin.profileId,
          voidReason: `Refunded: ${reason.data}`.slice(0, 300),
        },
      });
    }
    return true;
  });
  // The provider refund is idempotent per invoice, so a lost race is harmless.
  if (!done) return bad("This invoice was already refunded", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SOLICITOR_INVOICE_REFUNDED",
    entity: "InvestorProject",
    entityId: invoice.projectId,
    meta: { invoiceId, refundRef, reason: reason.data },
  });
  await notifyFee(
    invoice.project.leadInvestorId,
    "invoice_refunded",
    invoice.projectId,
    invoice.project.title,
    paths.investor,
  );
  await notifyFee(
    invoice.issuedBy,
    "invoice_refunded",
    invoice.projectId,
    invoice.project.title,
    paths.solicitor,
  );
  return { ok: true };
}

// ── Client money, tracked only ──────────────────────────────────────────

/**
 * The Solicitor records the deposit or completion money the Lead Investor
 * must send to the firm's client account by bank transfer. PropLink never
 * takes this money and never shows bank details.
 */
export async function recordLegalPayment(
  solicitor: Actor,
  projectId: string,
  raw: unknown,
): Promise<ServiceResult<{ paymentId: string }>> {
  const appointment = await ownAppointment(solicitor, projectId);
  if (!appointment) return bad("Project not found", 404);
  const parsed = legalPaymentSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
  if (CLOSED.includes(appointment.project.status)) {
    return bad("This project has finished", 409);
  }
  const paymentId = randomUUID();
  try {
    await db.projectLegalPayment.create({
      data: {
        id: paymentId,
        projectId,
        appointmentId: appointment.id,
        kind: parsed.data.kind,
        amountGBP: parsed.data.amount,
        dueOn: parsed.data.dueOn,
        note: parsed.data.note,
        recordedBy: solicitor.profileId,
      },
    });
  } catch (error) {
    const rule = refused(error);
    if (rule) {
      return rule.status === 409 && /already/.test(rule.error)
        ? bad(
            `There is already an open ${LEGAL_PAYMENT_LABEL[parsed.data.kind].toLowerCase()}; cancel it first`,
            409,
          )
        : rule;
    }
    throw error;
  }
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "LEGAL_PAYMENT_RECORDED",
    entity: "InvestorProject",
    entityId: projectId,
    meta: {
      paymentId,
      kind: parsed.data.kind,
      amountGBP: parsed.data.amount.toString(),
      dueOn: parsed.data.dueOn.toISOString().slice(0, 10),
    },
  });
  await notifyFee(
    appointment.project.leadInvestorId,
    "payment_due",
    projectId,
    appointment.project.title,
    paths.investor,
  );
  return { ok: true, data: { paymentId } };
}

/** The Lead Investor confirms they sent the money to the firm's client account. */
export async function confirmLegalPayment(
  lead: Actor,
  paymentId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (lead.role !== Role.INVESTOR) return bad("Only the Lead Investor confirms", 403);
  if (!uuid.safeParse(paymentId).success) return bad("Payment not found", 404);
  const payment = await db.projectLegalPayment.findUnique({
    where: { id: paymentId },
    select: {
      projectId: true,
      kind: true,
      recordedBy: true,
      project: { select: { title: true, leadInvestorId: true } },
    },
  });
  if (!payment || payment.project.leadInvestorId !== lead.profileId) {
    return bad("Payment not found", 404);
  }
  const updated = await db.projectLegalPayment.updateMany({
    where: { id: paymentId, status: LegalPaymentStatus.DUE },
    data: {
      status: LegalPaymentStatus.PAID_OUTSIDE,
      confirmedAt: now,
      confirmedBy: lead.profileId,
    },
  });
  if (updated.count === 0) return bad("This payment is no longer due", 409);
  await writeAudit({
    actorUserId: lead.legacyUserId,
    action: "LEGAL_PAYMENT_CONFIRMED",
    entity: "InvestorProject",
    entityId: payment.projectId,
    meta: { paymentId, kind: payment.kind },
  });
  await notifyFee(
    payment.recordedBy,
    "payment_confirmed",
    payment.projectId,
    payment.project.title,
    paths.solicitor,
  );
  return { ok: true };
}

/** The Solicitor who recorded it (or an Admin) cancels a due payment. */
export async function cancelLegalPayment(
  actor: Actor,
  paymentId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!uuid.safeParse(paymentId).success) return bad("Payment not found", 404);
  const payment = await db.projectLegalPayment.findUnique({
    where: { id: paymentId },
    select: { projectId: true, recordedBy: true },
  });
  const allowed =
    payment &&
    ((actor.role === Role.SOLICITOR && payment.recordedBy === actor.profileId) ||
      (await isSolicitorAdmin(actor)));
  if (!payment || !allowed) return bad("Payment not found", 404);
  const reason = reasonSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Give a reason");
  const updated = await db.projectLegalPayment.updateMany({
    where: { id: paymentId, status: LegalPaymentStatus.DUE },
    data: {
      status: LegalPaymentStatus.CANCELLED,
      cancelledAt: now,
      cancelledBy: actor.profileId,
      cancelReason: reason.data,
    },
  });
  if (updated.count === 0) return bad("This payment is no longer due", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "LEGAL_PAYMENT_CANCELLED",
    entity: "InvestorProject",
    entityId: payment.projectId,
    meta: { paymentId, reason: reason.data },
  });
  return { ok: true };
}
