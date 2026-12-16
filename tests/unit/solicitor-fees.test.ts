import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    $transaction: vi.fn(),
    investorProject: { findUnique: vi.fn() },
    profile: { findUnique: vi.fn() },
    projectSolicitor: { findFirst: vi.fn() },
    solicitorFirm: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    solicitorFeeSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    solicitorInvoice: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    projectLegalPayment: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    projectCost: { updateMany: vi.fn() },
  },
}));
vi.mock("@/env", () => ({
  areSolicitorFeePaymentsEnabled: vi.fn(() => true),
  getServerEnv: vi.fn(() => ({ APP_ORIGIN: "https://proplink.test" })),
}));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/admin/permissions", () => ({ hasAdminPermission: vi.fn() }));
vi.mock("@/services/solicitorFees/notify", () => ({
  notifyFee: vi.fn(),
  paths: { investor: (id: string) => `/i/${id}`, solicitor: (id: string) => `/s/${id}` },
}));
const provider = {
  createPayoutAccount: vi.fn(),
  createPayoutOnboardingLink: vi.fn(),
  getPayoutAccountStatus: vi.fn(),
  createFeeCheckoutSession: vi.fn(),
  refundFeePayment: vi.fn(),
};
vi.mock("@/services/billing", () => ({
  getBillingProvider: () => provider,
  BillingUnavailableError: class BillingUnavailableError extends Error {},
}));
vi.mock("@/services/projects/common", () => ({
  bad: (error: string, status = 400) => ({ ok: false, error, status }),
  databaseRule: () => null,
  poundsToPence: (raw: unknown) => {
    if (typeof raw !== "string" || !/^\d+(\.\d{1,2})?$/.test(raw)) return null;
    const [whole, fraction = ""] = raw.split(".");
    return BigInt(whole!) * BigInt(100) + BigInt((fraction + "00").slice(0, 2));
  },
}));

import { areSolicitorFeePaymentsEnabled } from "@/env";
import { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  confirmLegalPayment,
  issueInvoice,
  looksLikeBankDetails,
  recordLegalPayment,
  refundInvoice,
  solicitorFeesView,
  startInvoiceCheckout,
  updateFeeSettings,
  voidInvoice,
} from "@/services/solicitorFees/fees";
import { notifyFee } from "@/services/solicitorFees/notify";

/**
 * ADR-087 (OD-44): the Lead Investor pays the Solicitor's invoiced fees by
 * card, straight to the firm; client money (deposit, completion) is only
 * tracked. Bank details never travel through PropLink.
 */
const PROJECT = "abababab-abab-4bab-8bab-abababababab";
const INVOICE = "99999999-9999-4999-8999-999999999999";
const PAYMENT = "88888888-8888-4888-8888-888888888888";
const FIRM = "0b6f1c1e-3d2a-4c55-9e0b-6a1f2b3c4d5e";
const solicitor = {
  profileId: "22222222-2222-4222-8222-222222222222",
  legacyUserId: "legacy-sol",
  role: Role.SOLICITOR,
};
const lead = {
  profileId: "33333333-3333-4333-8333-333333333333",
  legacyUserId: "legacy-lead",
  role: Role.INVESTOR,
};
const coInvestor = { ...lead, profileId: "55555555-5555-4555-8555-555555555555" };
const admin = {
  profileId: "11111111-1111-4111-8111-111111111111",
  legacyUserId: "legacy-admin",
  role: Role.ADMIN,
};
const now = new Date("2026-11-28T10:00:00Z");

const appointment = {
  id: "77777777-7777-4777-8777-777777777777",
  firmId: FIRM,
  firmRecord: {
    id: FIRM,
    name: "Lawful LLP",
    status: "APPROVED",
    contactEmail: "fees@lawful.test",
    payoutAccountId: "acct_123",
    payoutsEnabled: true,
  },
  project: { title: "Terrace refurb", status: "FUNDED", leadInvestorId: lead.profileId },
};
const invoiceForPay = {
  projectId: PROJECT,
  kind: "ENGAGEMENT",
  reference: "INV-1",
  amountGBP: BigInt(30000),
  status: "ISSUED",
  appointment: { status: "ACTIVE" },
  firm: {
    name: "Lawful LLP",
    status: "APPROVED",
    payoutAccountId: "acct_123",
    payoutsEnabled: true,
  },
  project: { status: "FUNDED", leadInvestorId: lead.profileId },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(areSolicitorFeePaymentsEnabled).mockReturnValue(true);
  vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue(appointment as never);
  vi.mocked(db.solicitorFeeSettings.findUnique).mockResolvedValue(null);
  vi.mocked(db.solicitorInvoice.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(db.projectLegalPayment.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(db.profile.findUnique).mockResolvedValue({
    legacyUser: { email: "lead@example.test" },
  } as never);
  vi.mocked(hasAdminPermission).mockResolvedValue(true);
});

const invoiceInput = {
  kind: "ENGAGEMENT",
  reference: "INV-1",
  description: "Engagement fee on instruction",
  amount: "300.00",
};

describe("issuing invoices (Solicitor)", () => {
  it("is refused while card payments are switched off", async () => {
    vi.mocked(areSolicitorFeePaymentsEnabled).mockReturnValue(false);
    const result = await issueInvoice(solicitor, PROJECT, invoiceInput);
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(db.solicitorInvoice.create).not.toHaveBeenCalled();
  });

  it("is only for the project's own active Solicitor", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue(null);
    expect(await issueInvoice(solicitor, PROJECT, invoiceInput)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await issueInvoice(lead, PROJECT, invoiceInput)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("keeps an engagement fee within the Admin's limit (£500 by default)", async () => {
    const result = await issueInvoice(solicitor, PROJECT, {
      ...invoiceInput,
      amount: "500.01",
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(db.solicitorInvoice.create).not.toHaveBeenCalled();
  });

  it("needs the firm's card payments set up first", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue({
      ...appointment,
      firmRecord: { ...appointment.firmRecord, payoutsEnabled: false },
    } as never);
    const result = await issueInvoice(solicitor, PROJECT, invoiceInput);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/set up/i) });
  });

  it("refuses bank details in the description", async () => {
    const result = await issueInvoice(solicitor, PROJECT, {
      ...invoiceInput,
      description: "Pay to sort code 12-34-56",
    });
    expect(result).toMatchObject({ ok: false });
  });

  it("issues the invoice, audits it and tells the Lead Investor", async () => {
    const result = await issueInvoice(solicitor, PROJECT, invoiceInput);
    expect(result.ok).toBe(true);
    expect(db.solicitorInvoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: PROJECT,
        firmId: FIRM,
        kind: "ENGAGEMENT",
        amountGBP: BigInt(30000),
        issuedBy: solicitor.profileId,
      }),
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SOLICITOR_INVOICE_ISSUED" }),
    );
    expect(notifyFee).toHaveBeenCalledWith(
      lead.profileId,
      "invoice_issued",
      PROJECT,
      "Terrace refurb",
      expect.any(Function),
    );
  });
});

describe("voiding invoices", () => {
  const issued = {
    projectId: PROJECT,
    issuedBy: solicitor.profileId,
    status: "ISSUED",
    checkoutStartedAt: null as Date | null,
    project: { title: "Terrace refurb", leadInvestorId: lead.profileId },
  };

  it("is refused while the Lead Investor may be in Checkout", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue({
      ...issued,
      checkoutStartedAt: new Date(now.getTime() - 10 * 60 * 1000),
    } as never);
    const result = await voidInvoice(solicitor, INVOICE, "Issued in error", now);
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(db.solicitorInvoice.updateMany).not.toHaveBeenCalled();
  });

  it("lets the issuing Solicitor cancel an unpaid invoice with a reason", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue(issued as never);
    expect(await voidInvoice(solicitor, INVOICE, "Issued in error", now)).toEqual({
      ok: true,
    });
    expect(db.solicitorInvoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE, status: "ISSUED" },
      data: expect.objectContaining({ status: "VOID", voidReason: "Issued in error" }),
    });
  });

  it("hides another person's invoice", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue({
      ...issued,
      issuedBy: "someone-else",
    } as never);
    expect(await voidInvoice(solicitor, INVOICE, "Issued in error", now)).toMatchObject({
      status: 404,
    });
  });
});

describe("paying an invoice (Lead Investor)", () => {
  it("is only for the project's Lead Investor", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue(invoiceForPay as never);
    expect(await startInvoiceCheckout(coInvestor, INVOICE, now)).toMatchObject({
      status: 404,
    });
    expect(await startInvoiceCheckout(solicitor, INVOICE, now)).toMatchObject({
      status: 403,
    });
    expect(provider.createFeeCheckoutSession).not.toHaveBeenCalled();
  });

  it("refuses an invoice that is not open for payment", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue({
      ...invoiceForPay,
      status: "PAID",
    } as never);
    expect(await startInvoiceCheckout(lead, INVOICE, now)).toMatchObject({
      status: 409,
    });
  });

  it("opens a Checkout that pays the firm's own account the full amount", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue(invoiceForPay as never);
    provider.createFeeCheckoutSession.mockResolvedValue({
      sessionId: "cs_1",
      url: "https://checkout.test/cs_1",
    });
    const result = await startInvoiceCheckout(lead, INVOICE, now);
    expect(result).toEqual({ ok: true, data: { url: "https://checkout.test/cs_1" } });
    expect(provider.createFeeCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: INVOICE,
        payerProfileId: lead.profileId,
        amountPence: 30000,
        destinationAccountId: "acct_123",
        successUrl: `https://proplink.test/investor/projects/${PROJECT}?fee=paid`,
      }),
    );
    expect(db.solicitorInvoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE, status: "ISSUED" },
      data: { checkoutSessionId: "cs_1", checkoutStartedAt: now },
    });
  });

  it("refuses when the firm cannot take card payments", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue({
      ...invoiceForPay,
      firm: { ...invoiceForPay.firm, status: "SUSPENDED" },
    } as never);
    expect(await startInvoiceCheckout(lead, INVOICE, now)).toMatchObject({
      status: 409,
    });
  });
});

describe("refunds (Admin)", () => {
  const paid = {
    projectId: PROJECT,
    status: "PAID",
    paymentRef: "pi_1",
    costId: "66666666-6666-4666-8666-666666666666",
    issuedBy: solicitor.profileId,
    project: { title: "Terrace refurb", leadInvestorId: lead.profileId },
  };

  it("needs the Solicitor management permission", async () => {
    vi.mocked(hasAdminPermission).mockResolvedValue(false);
    expect(await refundInvoice(admin, INVOICE, "Firm withdrew", now)).toMatchObject({
      status: 403,
    });
    expect(provider.refundFeePayment).not.toHaveBeenCalled();
  });

  it("refunds through the provider, then marks it refunded and voids the cost", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue(paid as never);
    provider.refundFeePayment.mockResolvedValue({ refundRef: "re_1" });
    const tx = {
      solicitorInvoice: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      projectCost: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    vi.mocked(db.$transaction).mockImplementation(((run: (t: typeof tx) => unknown) =>
      run(tx)) as never);
    expect(await refundInvoice(admin, INVOICE, "Firm withdrew", now)).toEqual({
      ok: true,
    });
    expect(provider.refundFeePayment).toHaveBeenCalledWith({
      paymentRef: "pi_1",
      invoiceId: INVOICE,
    });
    expect(tx.solicitorInvoice.updateMany).toHaveBeenCalledWith({
      where: { id: INVOICE, status: "PAID" },
      data: expect.objectContaining({ status: "REFUNDED", refundRef: "re_1" }),
    });
    expect(tx.projectCost.updateMany).toHaveBeenCalledWith({
      where: { id: paid.costId, voidedAt: null },
      data: expect.objectContaining({ voidedBy: admin.profileId }),
    });
    expect(notifyFee).toHaveBeenCalledTimes(2);
  });

  it("only refunds a paid invoice", async () => {
    vi.mocked(db.solicitorInvoice.findUnique).mockResolvedValue({
      ...paid,
      status: "ISSUED",
      paymentRef: null,
    } as never);
    expect(await refundInvoice(admin, INVOICE, "Firm withdrew", now)).toMatchObject({
      status: 409,
    });
  });
});

describe("client money is tracked, never taken", () => {
  it("lets the Solicitor record a deposit due, without bank details", async () => {
    const ok = await recordLegalPayment(solicitor, PROJECT, {
      kind: "DEPOSIT",
      amount: "25000",
      dueOn: "2026-12-15",
      note: "10% deposit before exchange",
    });
    expect(ok.ok).toBe(true);
    expect(notifyFee).toHaveBeenCalledWith(
      lead.profileId,
      "payment_due",
      PROJECT,
      "Terrace refurb",
      expect.any(Function),
    );

    const refused = await recordLegalPayment(solicitor, PROJECT, {
      kind: "DEPOSIT",
      amount: "25000",
      dueOn: "2026-12-15",
      note: "Send to account 12345678",
    });
    expect(refused).toMatchObject({ ok: false });
  });

  it("lets only the Lead Investor confirm they paid", async () => {
    vi.mocked(db.projectLegalPayment.findUnique).mockResolvedValue({
      projectId: PROJECT,
      kind: "DEPOSIT",
      recordedBy: solicitor.profileId,
      project: { title: "Terrace refurb", leadInvestorId: lead.profileId },
    } as never);
    expect(await confirmLegalPayment(coInvestor, PAYMENT, now)).toMatchObject({
      status: 404,
    });
    expect(await confirmLegalPayment(lead, PAYMENT, now)).toEqual({ ok: true });
    expect(db.projectLegalPayment.updateMany).toHaveBeenCalledWith({
      where: { id: PAYMENT, status: "DUE" },
      data: { status: "PAID_OUTSIDE", confirmedAt: now, confirmedBy: lead.profileId },
    });
  });

  it("spots sort codes, account numbers and IBANs", () => {
    expect(looksLikeBankDetails("12-34-56")).toBe(true);
    expect(looksLikeBankDetails("acc 12345678")).toBe(true);
    expect(looksLikeBankDetails("GB29 NWBK 6016 1331 9268 19")).toBe(true);
    expect(looksLikeBankDetails("Our sort code is on the letter")).toBe(true);
    expect(looksLikeBankDetails("10% deposit before exchange")).toBe(false);
  });
});

describe("who sees the fees", () => {
  beforeEach(() => {
    vi.mocked(db.investorProject.findUnique).mockResolvedValue({
      id: PROJECT,
      status: "FUNDED",
      leadInvestorId: lead.profileId,
    } as never);
    vi.mocked(db.solicitorInvoice.findMany).mockResolvedValue([]);
    vi.mocked(db.projectLegalPayment.findMany).mockResolvedValue([]);
  });

  it("shows nothing to a co-investor", async () => {
    expect(await solicitorFeesView(coInvestor, PROJECT)).toBeNull();
  });

  it("lets the Lead Investor pay once the firm is ready", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue({
      id: appointment.id,
      firmRecord: {
        name: "Lawful LLP",
        status: "APPROVED",
        payoutsEnabled: true,
        sraNumber: "123456",
      },
    } as never);
    const view = await solicitorFeesView(lead, PROJECT);
    expect(view).toMatchObject({ role: "LEAD", canPay: true, canIssue: false });
  });
});

describe("limits (Admin)", () => {
  it("keeps the engagement limit at or below the card limit", async () => {
    const result = await updateFeeSettings(admin, {
      maxEngagementFee: "1000",
      maxCardPayment: "500",
    });
    expect(result).toMatchObject({ ok: false });
    expect(db.solicitorFeeSettings.upsert).not.toHaveBeenCalled();
  });

  it("saves valid limits and audits them", async () => {
    expect(
      await updateFeeSettings(admin, { maxEngagementFee: "400", maxCardPayment: "5000" }),
    ).toEqual({ ok: true });
    expect(db.solicitorFeeSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          maxEngagementFeeGBP: BigInt(40000),
          maxCardPaymentGBP: BigInt(500000),
        }),
      }),
    );
  });
});
