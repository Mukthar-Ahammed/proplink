import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    projectSolicitor: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    solicitorFirm: { findUnique: vi.fn() },
    solicitorNomination: { findFirst: vi.fn() },
    investorProject: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    solicitorSelection: { updateMany: vi.fn() },
  },
}));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/admin/permissions", () => ({ hasAdminPermission: vi.fn() }));
vi.mock("@/services/email/mailer", () => ({
  isMockMailer: () => true,
  sendSolicitorInviteEmail: vi.fn(),
  sendSolicitorInstructionEmail: vi.fn(),
}));
vi.mock("@/services/auth/agentAccountProvisioner", () => ({
  getAgentAccountProvisioner: vi.fn(),
}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  appOrigin: () => "http://localhost:3000",
  consumeRateLimits: vi.fn(),
  passwordSchema: { parse: (v: unknown) => v },
}));
vi.mock("@/env", () => ({ getServerEnv: () => ({ ALLOW_MOCKS: true }) }));
vi.mock("@/services/projects/solicitorSelection", () => ({
  openChoice: vi.fn(),
  announceAppointment: vi.fn(),
}));

import { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import {
  sendSolicitorInstructionEmail,
  sendSolicitorInviteEmail,
} from "@/services/email/mailer";
import {
  isProjectSolicitor,
  solicitorProjectIds,
} from "@/services/projects/solicitorAccess";
import { announceAppointment, openChoice } from "@/services/projects/solicitorSelection";
import {
  inviteSolicitor,
  listMyAppointments,
  respondToInstruction,
} from "@/services/projects/solicitors";

/**
 * ADR-086 Phase S2: one Solicitor login across projects. An existing
 * Solicitor account is instructed in the app (no link) for its own firm;
 * only that account answers; access is per project.
 */
const PROJECT = "abababab-abab-4bab-8bab-abababababab";
const OTHER_PROJECT = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
const FIRM = "0b6f1c1e-3d2a-4c55-9e0b-6a1f2b3c4d5e";
const OTHER_FIRM = "1c7f2d2f-4e3b-4d66-8f1c-7b2a3c4d5e6f";
const APPOINTMENT = "efefefef-efef-4fef-8fef-efefefefefef";
const admin = {
  profileId: "11111111-1111-4111-8111-111111111111",
  legacyUserId: "legacy-admin",
  role: Role.ADMIN,
};
const solicitor = {
  profileId: "22222222-2222-4222-8222-222222222222",
  legacyUserId: "legacy-sol",
  role: Role.SOLICITOR,
};
const appointments = vi.mocked(db.projectSolicitor);
const now = new Date("2026-11-27T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db.solicitorFirm.findUnique).mockResolvedValue({
    name: "Lawful LLP",
    status: "APPROVED",
  } as never);
  vi.mocked(db.investorProject.findUnique).mockResolvedValue({
    title: "Terrace refurb",
  } as never);
  vi.mocked(db.user.findUnique).mockResolvedValue(null);
  vi.mocked(db.solicitorNomination.findFirst).mockResolvedValue(null);
  appointments.create.mockResolvedValue({} as never);
  appointments.findFirst.mockResolvedValue(null);
  appointments.updateMany.mockResolvedValue({ count: 1 });
  vi.mocked(db.$transaction).mockImplementation((async (fn: (tx: typeof db) => unknown) =>
    fn(db)) as never);
  vi.mocked(db.solicitorSelection.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(openChoice).mockResolvedValue({
    id: "99999999-9999-4999-8999-999999999999",
    firmId: FIRM,
    agentResponse: null,
  } as never);
});

const details = {
  email: "sam@lawful.co.uk",
  name: "Sam Solicitor",
  firmId: FIRM,
};

describe("appointing", () => {
  it("invites a new person by link", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([]);
    const result = await inviteSolicitor(admin, PROJECT, details, now);
    expect(result).toMatchObject({ ok: true, data: { instructed: false } });
    const data = appointments.create.mock.calls[0]![0].data;
    expect(data.profileId).toBeNull();
    expect(data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sendSolicitorInviteEmail).toHaveBeenCalled();
    expect(sendSolicitorInstructionEmail).not.toHaveBeenCalled();
  });

  it("instructs an existing Solicitor account in the app, with no link", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([
      {
        id: solicitor.profileId,
        role: "SOLICITOR",
        name: "Sam Q. Solicitor",
        active: true,
      },
    ]);
    appointments.findFirst.mockResolvedValue({ firmId: FIRM } as never);
    const result = await inviteSolicitor(admin, PROJECT, details, now);
    expect(result).toMatchObject({ ok: true, data: { instructed: true } });
    expect(result.ok && "devInviteUrl" in result.data).toBe(false);
    const data = appointments.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      profileId: solicitor.profileId,
      tokenHash: null,
      name: "Sam Q. Solicitor",
      firmId: FIRM,
    });
    expect(sendSolicitorInstructionEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: details.email, firmName: "Lawful LLP" }),
    );
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "PROJECT_SOLICITOR_INSTRUCTED" }),
    );
  });

  it("refuses a Solicitor who works for another firm", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([
      { id: solicitor.profileId, role: "SOLICITOR", name: null, active: true },
    ]);
    appointments.findFirst.mockResolvedValue({ firmId: OTHER_FIRM } as never);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringMatching(/another firm/),
    });
    expect(appointments.create).not.toHaveBeenCalled();
  });

  it("refuses an email that belongs to a non-Solicitor account", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([
      { id: "x", role: "INVESTOR", name: null, active: true },
    ]);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
    });
    vi.mocked(db.$queryRaw).mockResolvedValue([]);
    vi.mocked(db.user.findUnique).mockResolvedValue({ id: "legacy" } as never);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
    });
    expect(appointments.create).not.toHaveBeenCalled();
  });

  it("refuses an inactive Solicitor account", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([
      { id: solicitor.profileId, role: "SOLICITOR", name: null, active: false },
    ]);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
    });
  });
});

describe("answering an instruction", () => {
  const pending = {
    status: "INVITED",
    expiresAt: new Date(now.getTime() + 86_400_000),
    projectId: PROJECT,
    invitedBy: admin.profileId,
    firmRecord: { status: "APPROVED" },
  };

  it("only the instructed Solicitor can answer", async () => {
    expect(
      await respondToInstruction({ ...solicitor, role: Role.AGENT }, APPOINTMENT, {
        accept: true,
      }),
    ).toMatchObject({ status: 403 });
    appointments.findFirst.mockResolvedValue(null);
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: true, noConflict: true },
        now,
      ),
    ).toMatchObject({ status: 404 });
    expect(appointments.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: APPOINTMENT, profileId: solicitor.profileId },
      }),
    );
  });

  it("accepting opens the project", async () => {
    appointments.findFirst.mockResolvedValue(pending as never);
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: true, noConflict: true },
        now,
      ),
    ).toEqual({ ok: true, data: { projectId: PROJECT } });
    expect(appointments.updateMany).toHaveBeenCalledWith({
      where: { id: APPOINTMENT, profileId: solicitor.profileId, status: "INVITED" },
      data: {
        status: "ACTIVE",
        acceptedAt: now,
        conflictConfirmedAt: now,
        feeQuoteGBP: null,
        feeQuoteNote: null,
      },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "PROJECT_SOLICITOR_ACCEPTED" }),
    );
  });

  it("declining needs a reason and ends it as the Solicitor", async () => {
    appointments.findFirst.mockResolvedValue(pending as never);
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: false, reason: "" },
        now,
      ),
    ).toMatchObject({ status: 400 });
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: false, reason: "Conflict: we act for the seller" },
        now,
      ),
    ).toMatchObject({ ok: true });
    expect(appointments.updateMany).toHaveBeenCalledWith({
      where: { id: APPOINTMENT, profileId: solicitor.profileId, status: "INVITED" },
      data: {
        status: "REVOKED",
        endedAt: now,
        endedBy: solicitor.profileId,
        endedReason: "Conflict: we act for the seller",
      },
    });
  });

  it("refuses expired, answered or suspended-firm instructions", async () => {
    appointments.findFirst.mockResolvedValue({
      ...pending,
      expiresAt: new Date(now.getTime() - 1),
    } as never);
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: true, noConflict: true },
        now,
      ),
    ).toMatchObject({ status: 409, error: expect.stringMatching(/expired/) });
    appointments.findFirst.mockResolvedValue({ ...pending, status: "ACTIVE" } as never);
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: true, noConflict: true },
        now,
      ),
    ).toMatchObject({ status: 409 });
    appointments.findFirst.mockResolvedValue({
      ...pending,
      firmRecord: { status: "SUSPENDED" },
    } as never);
    expect(
      await respondToInstruction(
        solicitor,
        APPOINTMENT,
        { accept: true, noConflict: true },
        now,
      ),
    ).toMatchObject({ status: 409, error: expect.stringMatching(/on hold/) });
    expect(appointments.updateMany).not.toHaveBeenCalled();
  });
});

describe("per-project access", () => {
  it("checks the exact project, only for Solicitors", async () => {
    appointments.findFirst.mockResolvedValue({ id: APPOINTMENT } as never);
    expect(await isProjectSolicitor(solicitor, PROJECT)).toBe(true);
    expect(appointments.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        profileId: solicitor.profileId,
        projectId: PROJECT,
        status: "ACTIVE",
      }),
      select: { id: true },
    });
    expect(await isProjectSolicitor({ ...solicitor, role: Role.AGENT }, PROJECT)).toBe(
      false,
    );
    expect(await isProjectSolicitor(solicitor, "not-a-uuid")).toBe(false);
    appointments.findFirst.mockResolvedValue(null);
    expect(await isProjectSolicitor(solicitor, OTHER_PROJECT)).toBe(false);
  });

  it("lists every active project", async () => {
    appointments.findMany.mockResolvedValue([
      { projectId: PROJECT },
      { projectId: OTHER_PROJECT },
    ] as never);
    expect(await solicitorProjectIds(solicitor)).toEqual([PROJECT, OTHER_PROJECT]);
    expect(await solicitorProjectIds({ ...solicitor, role: Role.ADMIN })).toEqual([]);
  });

  it("splits the home list into pending, active and finished", async () => {
    appointments.findMany.mockResolvedValue([
      { id: "a", status: "INVITED", expiresAt: new Date(now.getTime() + 1000) },
      { id: "b", status: "INVITED", expiresAt: new Date(now.getTime() - 1000) },
      { id: "c", status: "ACTIVE", expiresAt: now },
      { id: "d", status: "CLOSED", expiresAt: now },
    ] as never);
    const mine = await listMyAppointments(solicitor, now);
    expect(mine?.pending.map((r) => r.id)).toEqual(["a"]);
    expect(mine?.active.map((r) => r.id)).toEqual(["c"]);
    expect(mine?.closed.map((r) => r.id)).toEqual(["d"]);
  });
});

describe("appointing follows the Lead Investor's choice (S3)", () => {
  const CHOICE = "99999999-9999-4999-8999-999999999999";
  beforeEach(() => {
    vi.mocked(db.$queryRaw).mockResolvedValue([]);
  });

  it("appoints from the open choice and closes it as appointed", async () => {
    const result = await inviteSolicitor(admin, PROJECT, details, now);
    expect(result.ok).toBe(true);
    const created = appointments.create.mock.calls[0]![0].data;
    expect(created.appointedDirectlyReason).toBeNull();
    expect(db.solicitorSelection.updateMany).toHaveBeenCalledWith({
      where: { id: CHOICE, status: "PROPOSED" },
      data: expect.objectContaining({
        status: "APPOINTED",
        appointmentId: created.id,
        decidedBy: admin.profileId,
      }),
    });
    expect(announceAppointment).toHaveBeenCalledWith(PROJECT, "Lawful LLP");
  });

  it("needs a reason without a choice, for another firm, or over a conflict", async () => {
    vi.mocked(openChoice).mockResolvedValue(null);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/not chosen a firm/),
    });
    vi.mocked(openChoice).mockResolvedValue({
      id: CHOICE,
      firmId: OTHER_FIRM,
      agentResponse: null,
    } as never);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/not the firm/),
    });
    vi.mocked(openChoice).mockResolvedValue({
      id: CHOICE,
      firmId: FIRM,
      agentResponse: "CONFLICT",
    } as never);
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/conflict/),
    });
    expect(appointments.create).not.toHaveBeenCalled();
  });

  it("records the reason when the Admin appoints over a conflict", async () => {
    vi.mocked(openChoice).mockResolvedValue({
      id: CHOICE,
      firmId: FIRM,
      agentResponse: "CONFLICT",
    } as never);
    const result = await inviteSolicitor(
      admin,
      PROJECT,
      {
        ...details,
        overrideReason: "Conflict reviewed: the firm never acted for the agent",
      },
      now,
    );
    expect(result.ok).toBe(true);
    expect(appointments.create.mock.calls[0]![0].data.appointedDirectlyReason).toBe(
      "Conflict reviewed: the firm never acted for the agent",
    );
    expect(db.solicitorSelection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "APPOINTED",
          decisionNote: "Conflict reviewed: the firm never acted for the agent",
        }),
      }),
    );
  });

  it("turns the open choice down when another firm is appointed with a reason", async () => {
    vi.mocked(openChoice).mockResolvedValue({
      id: CHOICE,
      firmId: OTHER_FIRM,
      agentResponse: null,
    } as never);
    await inviteSolicitor(
      admin,
      PROJECT,
      { ...details, overrideReason: "Chosen firm cannot act in time" },
      now,
    );
    expect(db.solicitorSelection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "REJECTED",
          decisionNote: "Appointed another firm: Chosen firm cannot act in time",
        }),
      }),
    );
  });

  it("asks to reload when the choice changed meanwhile", async () => {
    vi.mocked(db.solicitorSelection.updateMany).mockResolvedValue({ count: 0 });
    expect(await inviteSolicitor(admin, PROJECT, details, now)).toMatchObject({
      status: 409,
      error: expect.stringMatching(/changed/),
    });
  });
});

describe("the Solicitor's confirmation and fee quote (S3)", () => {
  const pending = {
    status: "INVITED",
    expiresAt: new Date(now.getTime() + 86_400_000),
    projectId: PROJECT,
    invitedBy: admin.profileId,
    firmRecord: { status: "APPROVED" },
  };

  it("cannot accept without confirming no conflict", async () => {
    appointments.findFirst.mockResolvedValue(pending as never);
    expect(
      await respondToInstruction(solicitor, APPOINTMENT, { accept: true }, now),
    ).toMatchObject({ status: 400, error: expect.stringMatching(/conflict/) });
    expect(appointments.updateMany).not.toHaveBeenCalled();
  });

  it("stores the fee quote in pence", async () => {
    appointments.findFirst.mockResolvedValue(pending as never);
    await respondToInstruction(
      solicitor,
      APPOINTMENT,
      {
        accept: true,
        noConflict: true,
        feeQuote: "£2,500.5",
        feeQuoteNote: "Fixed fee, plus disbursements",
      },
      now,
    );
    expect(appointments.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conflictConfirmedAt: now,
          feeQuoteGBP: BigInt(250050),
          feeQuoteNote: "Fixed fee, plus disbursements",
        }),
      }),
    );
    for (const feeQuote of ["-5", "12.345", "lots"]) {
      expect(
        await respondToInstruction(
          solicitor,
          APPOINTMENT,
          { accept: true, noConflict: true, feeQuote },
          now,
        ),
      ).toMatchObject({ status: 400 });
    }
  });
});
