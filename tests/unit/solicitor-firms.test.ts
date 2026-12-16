import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    solicitorFirm: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    projectSolicitor: { count: vi.fn() },
  },
}));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/admin/permissions", () => ({ hasAdminPermission: vi.fn() }));

import { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  approveFirm,
  createFirm,
  firmDetailsSchema,
  firmIsApproved,
  removeFirm,
  suspendFirm,
  updateFirm,
} from "@/services/projects/solicitorFirms";

/**
 * ADR-086 (OD-41): the approved Solicitor firm panel. Only Admins holding
 * Solicitor management change it; approval needs an SRA number and a
 * recorded register check; a new SRA number needs a fresh check; a firm on
 * a live project can be suspended but not removed.
 */
const FIRM = "0b6f1c1e-3d2a-4c55-9e0b-6a1f2b3c4d5e";
const admin = {
  profileId: "11111111-1111-4111-8111-111111111111",
  legacyUserId: "legacy-admin",
  role: Role.ADMIN,
};
const firm = vi.mocked(db.solicitorFirm);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasAdminPermission).mockResolvedValue(true);
  firm.updateMany.mockResolvedValue({ count: 1 });
  firm.create.mockResolvedValue({} as never);
  vi.mocked(db.projectSolicitor.count).mockResolvedValue(0);
});

describe("who may change the panel", () => {
  it("refuses non-Admins and Admins without Solicitor management", async () => {
    expect(
      await createFirm({ ...admin, role: Role.AGENT }, { name: "Lawful LLP" }),
    ).toMatchObject({ ok: false, status: 403 });
    vi.mocked(hasAdminPermission).mockResolvedValue(false);
    expect(await createFirm(admin, { name: "Lawful LLP" })).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(await suspendFirm(admin, FIRM, "reason")).toMatchObject({ status: 403 });
    expect(firm.create).not.toHaveBeenCalled();
    expect(hasAdminPermission).toHaveBeenCalledWith(
      admin.profileId,
      "SOLICITOR_MANAGEMENT",
    );
  });
});

describe("firm details", () => {
  it("cleans and validates input", () => {
    const parsed = firmDetailsSchema.parse({
      name: "  Lawful\u0000 &  Co LLP ",
      sraNumber: "612 345",
      officeAddress: "",
      contactEmail: " Desk@Lawful.CO.UK ",
      insuranceRenewsOn: "2027-03-31",
    });
    expect(parsed).toEqual({
      name: "Lawful & Co LLP",
      sraNumber: "612345",
      officeAddress: null,
      contactEmail: "desk@lawful.co.uk",
      insuranceRenewsOn: new Date("2027-03-31T00:00:00Z"),
    });
    expect(firmDetailsSchema.safeParse({ name: "X" }).success).toBe(false);
    expect(firmDetailsSchema.safeParse({ name: "Firm", sraNumber: "12ab" }).success).toBe(
      false,
    );
    expect(
      firmDetailsSchema.safeParse({ name: "Firm", insuranceRenewsOn: "31/03/2027" })
        .success,
    ).toBe(false);
    expect(firmDetailsSchema.safeParse({ name: "Firm", extra: 1 }).success).toBe(false);
  });

  it("adds a firm unchecked and audits it", async () => {
    const result = await createFirm(admin, { name: "Lawful LLP", sraNumber: "612345" });
    expect(result.ok).toBe(true);
    expect(firm.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "Lawful LLP",
        sraNumber: "612345",
        createdBy: admin.profileId,
      }),
    });
    expect(firm.create.mock.calls[0]![0].data).not.toHaveProperty("status");
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SOLICITOR_FIRM_ADDED",
        entity: "SolicitorFirm",
      }),
    );
  });

  it("reports a duplicate SRA number", async () => {
    firm.create.mockRejectedValue({ code: "23505", message: "duplicate" });
    expect(await createFirm(admin, { name: "Lawful LLP", sraNumber: "612345" })).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/SRA number/) }),
    );
  });

  it("sends an approved firm back for checking when its SRA number changes", async () => {
    const updatedAt = new Date();
    firm.findUnique.mockResolvedValue({
      status: "APPROVED",
      sraNumber: "612345",
      updatedAt,
    } as never);
    const result = await updateFirm(admin, FIRM, {
      name: "Lawful LLP",
      sraNumber: "999999",
    });
    expect(result).toEqual({ ok: true, data: { needsCheck: true } });
    expect(firm.updateMany).toHaveBeenCalledWith({
      where: { id: FIRM, status: "APPROVED", updatedAt },
      data: expect.objectContaining({ sraNumber: "999999", status: "PENDING" }),
    });
  });

  it("keeps an approved firm approved when the SRA number is unchanged", async () => {
    firm.findUnique.mockResolvedValue({
      status: "APPROVED",
      sraNumber: "612345",
      updatedAt: new Date(),
    } as never);
    const result = await updateFirm(admin, FIRM, {
      name: "Lawful Law",
      sraNumber: "612345",
    });
    expect(result).toEqual({ ok: true, data: { needsCheck: false } });
    expect(firm.updateMany.mock.calls[0]![0].data).not.toHaveProperty("status");
  });

  it("refuses to change a removed firm or a suspended firm's SRA number", async () => {
    firm.findUnique.mockResolvedValue({ status: "REMOVED", sraNumber: null } as never);
    expect(await updateFirm(admin, FIRM, { name: "Lawful LLP" })).toMatchObject({
      status: 409,
    });
    firm.findUnique.mockResolvedValue({
      status: "SUSPENDED",
      sraNumber: "612345",
    } as never);
    expect(
      await updateFirm(admin, FIRM, { name: "Lawful LLP", sraNumber: "777777" }),
    ).toMatchObject({ status: 409 });
    expect(firm.updateMany).not.toHaveBeenCalled();
  });

  it("asks to reload when the firm changed meanwhile", async () => {
    firm.findUnique.mockResolvedValue({
      status: "PENDING",
      sraNumber: null,
      updatedAt: new Date(),
    } as never);
    firm.updateMany.mockResolvedValue({ count: 0 });
    expect(await updateFirm(admin, FIRM, { name: "Lawful LLP" })).toMatchObject({
      status: 409,
    });
  });
});

describe("approving", () => {
  const now = new Date("2026-11-27T10:00:00Z");

  it("needs the register check confirmed and a note", async () => {
    expect(
      await approveFirm(admin, FIRM, { registerChecked: false, checkNote: "ok then" }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      await approveFirm(admin, FIRM, { registerChecked: true, checkNote: "" }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(firm.updateMany).not.toHaveBeenCalled();
  });

  it("needs an SRA number on file", async () => {
    firm.findUnique.mockResolvedValue({ status: "PENDING", sraNumber: null } as never);
    expect(
      await approveFirm(admin, FIRM, { registerChecked: true, checkNote: "Authorised" }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/SRA number/) });
  });

  it("records who checked, when and what", async () => {
    firm.findUnique.mockResolvedValue({
      status: "PENDING",
      sraNumber: "612345",
      insuranceRenewsOn: null,
    } as never);
    const result = await approveFirm(
      admin,
      FIRM,
      {
        registerChecked: true,
        checkNote: "Authorised, no conditions",
        insuranceRenewsOn: "2027-01-31",
      },
      now,
    );
    expect(result).toEqual({ ok: true });
    expect(firm.updateMany).toHaveBeenCalledWith({
      where: { id: FIRM, status: "PENDING" },
      data: {
        status: "APPROVED",
        checkedAt: now,
        checkedBy: admin.profileId,
        checkNote: "Authorised, no conditions",
        insuranceRenewsOn: new Date("2027-01-31T00:00:00Z"),
      },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SOLICITOR_FIRM_APPROVED" }),
    );
  });

  it("reinstates a suspended firm with a fresh check", async () => {
    firm.findUnique.mockResolvedValue({
      status: "SUSPENDED",
      sraNumber: "612345",
      insuranceRenewsOn: null,
    } as never);
    await approveFirm(admin, FIRM, { registerChecked: true, checkNote: "Restored" }, now);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SOLICITOR_FIRM_REINSTATED" }),
    );
  });

  it("refuses an already approved or removed firm", async () => {
    for (const status of ["APPROVED", "REMOVED"]) {
      firm.findUnique.mockResolvedValue({ status, sraNumber: "612345" } as never);
      expect(
        await approveFirm(admin, FIRM, { registerChecked: true, checkNote: "Again" }),
      ).toMatchObject({ status: 409 });
    }
  });
});

describe("suspending and removing", () => {
  it("suspends an approved firm and reports its live appointments", async () => {
    firm.findUnique.mockResolvedValue({ status: "APPROVED" } as never);
    vi.mocked(db.projectSolicitor.count).mockResolvedValue(2);
    const result = await suspendFirm(admin, FIRM, "SRA intervention notice");
    expect(result).toEqual({ ok: true, data: { liveAppointments: 2 } });
    expect(firm.updateMany).toHaveBeenCalledWith({
      where: { id: FIRM, status: "APPROVED" },
      data: expect.objectContaining({
        status: "SUSPENDED",
        statusReason: "SRA intervention notice",
        statusChangedBy: admin.profileId,
      }),
    });
  });

  it("only suspends an approved firm", async () => {
    firm.findUnique.mockResolvedValue({ status: "PENDING" } as never);
    expect(await suspendFirm(admin, FIRM, "reason")).toMatchObject({ status: 409 });
  });

  it("refuses to remove a firm with a live appointment", async () => {
    firm.findUnique.mockResolvedValue({ status: "SUSPENDED" } as never);
    vi.mocked(db.projectSolicitor.count).mockResolvedValue(1);
    expect(await removeFirm(admin, FIRM, "Closed down")).toMatchObject({ status: 409 });
    expect(firm.updateMany).not.toHaveBeenCalled();
  });

  it("removes an unused firm with a reason", async () => {
    firm.findUnique.mockResolvedValue({ status: "PENDING" } as never);
    expect(await removeFirm(admin, FIRM, "Duplicate entry")).toEqual({
      ok: true,
      data: { liveAppointments: 0 },
    });
    expect(await removeFirm(admin, FIRM, "")).toMatchObject({ status: 400 });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SOLICITOR_FIRM_REMOVED" }),
    );
  });

  it("does not remove twice", async () => {
    firm.findUnique.mockResolvedValue({ status: "REMOVED" } as never);
    expect(await removeFirm(admin, FIRM, "again")).toMatchObject({ status: 409 });
  });
});

describe("firmIsApproved", () => {
  it("is true only for an approved firm", async () => {
    firm.findUnique.mockResolvedValue({ status: "APPROVED" } as never);
    expect(await firmIsApproved(FIRM)).toBe(true);
    firm.findUnique.mockResolvedValue({ status: "SUSPENDED" } as never);
    expect(await firmIsApproved(FIRM)).toBe(false);
    expect(await firmIsApproved("not-a-uuid")).toBe(false);
  });
});
