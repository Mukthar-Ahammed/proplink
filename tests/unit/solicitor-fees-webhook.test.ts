import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn(() => Promise.resolve()) }));
vi.mock("@/services/solicitorFees/notify", () => ({
  notifyFee: vi.fn(),
  paths: { investor: (id: string) => `/i/${id}`, solicitor: (id: string) => `/s/${id}` },
}));
const provider = { refundFeePayment: vi.fn() };
vi.mock("@/services/billing", () => ({ getBillingProvider: () => provider }));

import { notifyFee } from "@/services/solicitorFees/notify";
import { applySolicitorFeeEvent } from "@/services/solicitorFees/webhook";

/**
 * ADR-087: a verified paid Checkout marks the invoice paid and records the
 * legal fees cost in one transaction; anything PropLink cannot accept is
 * refunded to the payer after the commit.
 */
const INVOICE = "99999999-9999-4999-8999-999999999999";
const PROJECT = "abababab-abab-4bab-8bab-abababababab";
const SOLICITOR = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";
const created = new Date("2026-11-28T10:00:00Z");

const invoice = {
  id: INVOICE,
  projectId: PROJECT,
  kind: "DISBURSEMENT",
  reference: "INV-7",
  amountGBP: BigInt(35000),
  status: "ISSUED",
  paymentRef: null as string | null,
  issuedBy: SOLICITOR,
  appointment: { status: "ACTIVE", profileId: SOLICITOR },
  project: {
    title: "Terrace refurb",
    status: "IN_WORKS",
    leadInvestorId: LEAD as string | null,
    lead: { legacyUserId: "legacy-lead" },
  },
};

function makeTx(row: unknown) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([]),
    solicitorInvoice: {
      findUnique: vi.fn().mockResolvedValue(row),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    projectCost: { create: vi.fn().mockResolvedValue({}) },
  };
}

const paidEvent = {
  kind: "fee_checkout_completed" as const,
  sessionId: "cs_1",
  invoiceId: INVOICE,
  paymentRef: "pi_1",
  amountPence: 35000,
  paid: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  provider.refundFeePayment.mockResolvedValue({ refundRef: "re_auto" });
});

describe("solicitor fee webhook", () => {
  it("marks the invoice paid by the Lead and records a legal fees cost", async () => {
    const tx = makeTx(invoice);
    const applied = await applySolicitorFeeEvent(tx as never, paidEvent, created);
    expect(applied.result).toBe("applied");
    expect(tx.projectCost.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: PROJECT,
        category: "LEGAL_FEES",
        amountGBP: BigInt(35000),
        recordedBy: SOLICITOR,
      }),
    });
    const costId = tx.projectCost.create.mock.calls[0]![0].data.id;
    expect(tx.solicitorInvoice.update).toHaveBeenCalledWith({
      where: { id: INVOICE },
      data: {
        status: "PAID",
        paidAt: created,
        paidBy: LEAD,
        paymentRef: "pi_1",
        costId,
      },
    });
    await applied.after?.();
    expect(notifyFee).toHaveBeenCalledTimes(2);
    expect(provider.refundFeePayment).not.toHaveBeenCalled();
  });

  it("ignores a replay of a payment already recorded", async () => {
    const tx = makeTx({ ...invoice, status: "PAID", paymentRef: "pi_1" });
    const applied = await applySolicitorFeeEvent(tx as never, paidEvent, created);
    expect(applied).toEqual({ result: "ignored" });
    expect(tx.solicitorInvoice.update).not.toHaveBeenCalled();
  });

  it("refunds a second payment of an invoice that is already paid", async () => {
    const tx = makeTx({ ...invoice, status: "PAID", paymentRef: "pi_other" });
    const applied = await applySolicitorFeeEvent(tx as never, paidEvent, created);
    expect(applied.result).toBe("ignored");
    expect(tx.solicitorInvoice.update).not.toHaveBeenCalled();
    await applied.after?.();
    expect(provider.refundFeePayment).toHaveBeenCalledWith({
      paymentRef: "pi_1",
      invoiceId: INVOICE,
    });
  });

  it("refunds a payment of the wrong amount", async () => {
    const tx = makeTx(invoice);
    const applied = await applySolicitorFeeEvent(
      tx as never,
      { ...paidEvent, amountPence: 100 },
      created,
    );
    expect(applied.result).toBe("ignored");
    await applied.after?.();
    expect(provider.refundFeePayment).toHaveBeenCalled();
  });

  it("records no cost once the Solicitor has stopped acting, but keeps the payment", async () => {
    const tx = makeTx({
      ...invoice,
      appointment: { status: "CLOSED", profileId: SOLICITOR },
    });
    const applied = await applySolicitorFeeEvent(tx as never, paidEvent, created);
    expect(applied.result).toBe("applied");
    expect(tx.projectCost.create).not.toHaveBeenCalled();
    expect(tx.solicitorInvoice.update).toHaveBeenCalledWith({
      where: { id: INVOICE },
      data: expect.objectContaining({ status: "PAID", costId: null }),
    });
  });

  it("does nothing for an unpaid (pending) Checkout", async () => {
    const tx = makeTx(invoice);
    const applied = await applySolicitorFeeEvent(
      tx as never,
      { ...paidEvent, paid: false },
      created,
    );
    expect(applied).toEqual({ result: "ignored" });
    expect(tx.solicitorInvoice.findUnique).not.toHaveBeenCalled();
  });

  it("clears an expired Checkout only if it is the one last opened", async () => {
    const tx = makeTx(invoice);
    const applied = await applySolicitorFeeEvent(
      tx as never,
      { kind: "fee_checkout_expired", sessionId: "cs_1", invoiceId: INVOICE },
      created,
    );
    expect(applied.result).toBe("applied");
    expect(tx.solicitorInvoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE, status: "ISSUED", checkoutSessionId: "cs_1" },
      data: { checkoutSessionId: null, checkoutStartedAt: null },
    });
  });
});
