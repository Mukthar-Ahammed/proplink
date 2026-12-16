import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { Prisma } from "@/generated/prisma/client";
import {
  InvestorProjectStatus,
  ProjectCostCategory,
  ProjectSolicitorStatus,
  SolicitorInvoiceStatus,
} from "@/generated/prisma/enums";
import { writeAudit } from "@/services/admin/audit";
import { getBillingProvider } from "@/services/billing";
import type { BillingEventData } from "@/services/billing/types";
import { notifyFee, paths } from "@/services/solicitorFees/notify";

/**
 * Applies a verified solicitor fee Checkout event (ADR-087) inside the
 * billing webhook's transaction, so the event record and its effects commit
 * together. Work that talks to people or the provider (notices, refunding a
 * payment that cannot be accepted) runs after the commit.
 */

type Tx = Prisma.TransactionClient;
type FeeEvent = Extract<
  BillingEventData,
  { kind: "fee_checkout_completed" | "fee_checkout_expired" }
>;
export type FeeApplied = {
  result: "applied" | "ignored";
  after?: () => Promise<void>;
};

const COST_LABEL = {
  ENGAGEMENT: "Solicitor engagement fee",
  DISBURSEMENT: "Solicitor searches and disbursements",
  ABORTIVE: "Solicitor abortive fees",
} as const;

const log = (event: string, meta: Record<string, unknown> = {}) =>
  console.warn(JSON.stringify({ event: `solicitor_fee.${event}`, ...meta }));

/** A payment PropLink cannot accept goes straight back to the payer. */
function refundUnaccepted(paymentRef: string, invoiceId: string, why: string) {
  return async () => {
    try {
      const { refundRef } = await getBillingProvider().refundFeePayment({
        paymentRef,
        invoiceId,
      });
      log("payment_refunded_automatically", { invoiceId, why, refundRef });
    } catch {
      // Logged for the Admin to refund by hand in the provider's dashboard.
      console.error(
        JSON.stringify({
          event: "solicitor_fee.automatic_refund_failed",
          invoiceId,
          why,
        }),
      );
    }
  };
}

export async function applySolicitorFeeEvent(
  tx: Tx,
  data: FeeEvent,
  eventCreated: Date,
): Promise<FeeApplied> {
  const invoiceId =
    data.invoiceId && z.uuid().safeParse(data.invoiceId).success ? data.invoiceId : null;
  if (!invoiceId) {
    log("unknown_invoice", { sessionId: data.sessionId });
    return { result: "ignored" };
  }

  if (data.kind === "fee_checkout_expired") {
    // Only the Checkout we last opened clears; a newer one stays.
    const cleared = await tx.solicitorInvoice.updateMany({
      where: {
        id: invoiceId,
        status: SolicitorInvoiceStatus.ISSUED,
        checkoutSessionId: data.sessionId,
      },
      data: { checkoutSessionId: null, checkoutStartedAt: null },
    });
    return { result: cleared.count > 0 ? "applied" : "ignored" };
  }

  // Cards settle at once; anything still pending is not a payment yet.
  if (!data.paid || !data.paymentRef) return { result: "ignored" };
  const paymentRef = data.paymentRef;

  // Lock the invoice so two paid Checkouts cannot both be accepted.
  await tx.$queryRaw`SELECT id FROM public.solicitor_invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
  const invoice = await tx.solicitorInvoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      projectId: true,
      kind: true,
      reference: true,
      amountGBP: true,
      status: true,
      paymentRef: true,
      issuedBy: true,
      appointment: { select: { status: true, profileId: true } },
      project: {
        select: {
          title: true,
          status: true,
          leadInvestorId: true,
          lead: { select: { legacyUserId: true } },
        },
      },
    },
  });
  if (!invoice) {
    log("unknown_invoice", { sessionId: data.sessionId });
    return {
      result: "ignored",
      after: refundUnaccepted(paymentRef, invoiceId, "unknown"),
    };
  }
  if (
    invoice.status === SolicitorInvoiceStatus.PAID &&
    invoice.paymentRef === paymentRef
  ) {
    return { result: "ignored" }; // Already recorded (a replay under a new event id).
  }
  const lead = invoice.project.leadInvestorId;
  const acceptable =
    invoice.status === SolicitorInvoiceStatus.ISSUED &&
    BigInt(data.amountPence) === invoice.amountGBP &&
    lead !== null;
  if (!acceptable) {
    log("payment_not_accepted", { invoiceId, status: invoice.status });
    return {
      result: "ignored",
      after: refundUnaccepted(paymentRef, invoiceId, `invoice ${invoice.status}`),
    };
  }

  // The fee becomes a legal fees project cost, recorded in the issuing
  // Solicitor's name while they still act on a live project.
  const stillActing =
    invoice.appointment.status === ProjectSolicitorStatus.ACTIVE &&
    invoice.appointment.profileId === invoice.issuedBy &&
    invoice.project.status !== InvestorProjectStatus.SOLD &&
    invoice.project.status !== InvestorProjectStatus.CLOSED;
  let costId: string | null = null;
  if (stillActing) {
    costId = randomUUID();
    await tx.projectCost.create({
      data: {
        id: costId,
        projectId: invoice.projectId,
        category: ProjectCostCategory.LEGAL_FEES,
        description:
          `${COST_LABEL[invoice.kind]}, invoice ${invoice.reference} (paid by card in PropLink)`.slice(
            0,
            300,
          ),
        amountGBP: invoice.amountGBP,
        incurredOn: new Date(`${eventCreated.toISOString().slice(0, 10)}T00:00:00.000Z`),
        recordedBy: invoice.issuedBy,
      },
    });
  } else {
    log("cost_not_recorded", { invoiceId });
  }
  await tx.solicitorInvoice.update({
    where: { id: invoiceId },
    data: {
      status: SolicitorInvoiceStatus.PAID,
      paidAt: eventCreated,
      paidBy: lead,
      paymentRef,
      costId,
    },
  });

  const legacyUserId = invoice.project.lead?.legacyUserId ?? null;
  const title = invoice.project.title;
  return {
    result: "applied",
    after: async () => {
      if (legacyUserId) {
        await writeAudit({
          actorUserId: legacyUserId,
          action: "SOLICITOR_INVOICE_PAID",
          entity: "InvestorProject",
          entityId: invoice.projectId,
          meta: {
            invoiceId,
            paymentRef,
            amountGBP: invoice.amountGBP.toString(),
            ...(costId ? { costId } : {}),
          },
        }).catch(() => log("audit_failed", { invoiceId }));
      }
      await notifyFee(
        invoice.issuedBy,
        "invoice_paid",
        invoice.projectId,
        title,
        paths.solicitor,
      );
      await notifyFee(lead, "invoice_paid", invoice.projectId, title, paths.investor);
    },
  };
}
