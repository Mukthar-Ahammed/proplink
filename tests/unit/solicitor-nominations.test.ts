import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    solicitorNomination: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    solicitorFirm: { findUnique: vi.fn() },
    investorProject: { findUnique: vi.fn() },
    projectSolicitor: { findFirst: vi.fn() },
    profile: { findUnique: vi.fn() },
  },
}));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/email/mailer", () => ({
  isMockMailer: () => true,
  sendSolicitorNominationEmail: vi.fn(),
}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  appOrigin: () => "http://localhost:3000",
  consumeRateLimits: vi.fn(),
}));
vi.mock("@/env", () => ({ getServerEnv: () => ({ ALLOW_MOCKS: true }) }));
vi.mock("@/services/projects/solicitorSelection", () => ({ openChoice: vi.fn() }));
vi.mock("@/services/projects/solicitors", () => ({
  SOLICITOR_INVITE_TTL_MS: 7 * 24 * 60 * 60 * 1000,
  inviteSolicitor: vi.fn(),
}));

import { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { consumeRateLimits } from "@/services/auth/supabaseAuthService";
import { sendSolicitorNominationEmail } from "@/services/email/mailer";
import {
  inspectFirmNomination,
  nominateFirmSolicitor,
  requestFirmNomination,
  resendFirmNomination,
  withdrawFirmNomination,
} from "@/services/projects/solicitorNominations";
import { openChoice } from "@/services/projects/solicitorSelection";
import { inviteSolicitor } from "@/services/projects/solicitors";

/**
 * ADR-090: the Admin appoints an approved firm; the firm's contact email
 * gets a single-use link to name the Solicitor, which sends the normal
 * invitation on behalf of that Admin.
 */
const PROJECT = "abababab-abab-4bab-8bab-abababababab";
const FIRM = "0b6f1c1e-3d2a-4c55-9e0b-6a1f2b3c4d5e";
const OTHER_FIRM = "1c7f2d2f-4e3b-4d66-8f1c-7b2a3c4d5e6f";
const NOMINATION = "efefefef-efef-4fef-8fef-efefefefefef";
const APPOINTMENT = "12121212-1212-4212-8212-121212121212";
const admin = {
  profileId: "11111111-1111-4111-8111-111111111111",
  legacyUserId: "legacy-admin",
  role: Role.ADMIN,
};
const now = new Date("2026-11-28T10:00:00Z");
const TOKEN = "t".repeat(43);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const nominations = vi.mocked(db.solicitorNomination);

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: NOMINATION,
    status: "PENDING",
    tokenHash: sha256(TOKEN),
    expiresAt: new Date("2026-12-05T10:00:00Z"),
    projectId: PROJECT,
    firmId: FIRM,
    requestedBy: admin.profileId,
    appointedDirectlyReason: null,
    project: { title: "Terrace refurb" },
    firm: { name: "Lawful LLP", status: "APPROVED" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(openChoice).mockResolvedValue({
    id: "99999999-9999-4999-8999-999999999999",
    firmId: FIRM,
    agentResponse: null,
  } as never);
  vi.mocked(db.solicitorFirm.findUnique).mockResolvedValue({
    name: "Lawful LLP",
    status: "APPROVED",
    contactEmail: "office@lawful.test",
  } as never);
  vi.mocked(db.investorProject.findUnique).mockResolvedValue({
    title: "Terrace refurb",
  } as never);
  vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue(null);
  nominations.create.mockResolvedValue({} as never);
  nominations.updateMany.mockResolvedValue({ count: 1 });
  vi.mocked(consumeRateLimits).mockResolvedValue(true);
  vi.mocked(db.profile.findUnique).mockResolvedValue({
    role: Role.ADMIN,
    legacyUserId: "legacy-admin",
  } as never);
});

describe("the Admin appoints a firm", () => {
  it("emails the firm's contact a single-use link and stores only its hash", async () => {
    const result = await requestFirmNomination(admin, PROJECT, { firmId: FIRM }, now);
    expect(result).toMatchObject({ ok: true, data: { sentTo: "office@lawful.test" } });
    const data = nominations.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      projectId: PROJECT,
      firmId: FIRM,
      sentTo: "office@lawful.test",
      requestedBy: admin.profileId,
      appointedDirectlyReason: null,
    });
    expect(data.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(data.expiresAt).toEqual(new Date("2026-12-05T10:00:00Z"));
    const mail = vi.mocked(sendSolicitorNominationEmail).mock.calls[0]![0];
    expect(mail.to).toBe("office@lawful.test");
    const token = new URL(mail.nominationUrl).hash.replace("#token=", "");
    expect(mail.nominationUrl).toContain("/invite/firm#token=");
    expect(sha256(token)).toBe(data.tokenHash);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "PROJECT_SOLICITOR_FIRM_ASKED" }),
    );
  });

  it("needs a reason when it is not the Lead Investor's choice", async () => {
    const refused = await requestFirmNomination(
      admin,
      PROJECT,
      { firmId: OTHER_FIRM },
      now,
    );
    expect(refused).toMatchObject({ ok: false, status: 409 });
    const allowed = await requestFirmNomination(
      admin,
      PROJECT,
      { firmId: OTHER_FIRM, overrideReason: "Lead's firm cannot act in time" },
      now,
    );
    expect(allowed.ok).toBe(true);
    expect(nominations.create.mock.calls[0]![0].data.appointedDirectlyReason).toBe(
      "Lead's firm cannot act in time",
    );
  });

  it("refuses a firm without a contact email, or that is not approved", async () => {
    vi.mocked(db.solicitorFirm.findUnique).mockResolvedValueOnce({
      name: "Lawful LLP",
      status: "APPROVED",
      contactEmail: null,
    } as never);
    const noEmail = await requestFirmNomination(admin, PROJECT, { firmId: FIRM }, now);
    expect(noEmail).toMatchObject({ ok: false, status: 409 });
    vi.mocked(db.solicitorFirm.findUnique).mockResolvedValueOnce({
      name: "Lawful LLP",
      status: "SUSPENDED",
      contactEmail: "office@lawful.test",
    } as never);
    const suspended = await requestFirmNomination(admin, PROJECT, { firmId: FIRM }, now);
    expect(suspended).toMatchObject({ ok: false, status: 409 });
    expect(nominations.create).not.toHaveBeenCalled();
  });

  it("refuses when the project already has a Solicitor", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue({
      id: APPOINTMENT,
    } as never);
    const result = await requestFirmNomination(admin, PROJECT, { firmId: FIRM }, now);
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(nominations.create).not.toHaveBeenCalled();
  });

  it("is Admin only", async () => {
    const result = await requestFirmNomination(
      { ...admin, role: Role.AGENT },
      PROJECT,
      { firmId: FIRM },
      now,
    );
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it("re-sends with a fresh link and withdraws with a reason", async () => {
    nominations.findUnique.mockResolvedValue({
      status: "PENDING",
      projectId: PROJECT,
      project: { title: "Terrace refurb" },
      firm: { name: "Lawful LLP", status: "APPROVED", contactEmail: "new@lawful.test" },
    } as never);
    const resent = await resendFirmNomination(admin, NOMINATION, now);
    expect(resent).toMatchObject({ ok: true, data: { sentTo: "new@lawful.test" } });
    expect(nominations.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: NOMINATION, status: "PENDING" },
      data: { sentTo: "new@lawful.test" },
    });

    const noReason = await withdrawFirmNomination(admin, NOMINATION, "", now);
    expect(noReason.ok).toBe(false);
    const withdrawn = await withdrawFirmNomination(
      admin,
      NOMINATION,
      "Lead changed firm",
      now,
    );
    expect(withdrawn.ok).toBe(true);
    expect(nominations.updateMany.mock.calls[1]![0]).toMatchObject({
      where: { id: NOMINATION, status: "PENDING" },
      data: { status: "WITHDRAWN", withdrawnReason: "Lead changed firm" },
    });
  });
});

describe("the firm names its Solicitor", () => {
  const answer = { token: TOKEN, name: "Sam Solicitor", email: " Sam@Lawful.co.uk " };

  it("shows the firm and project for a valid link only", async () => {
    nominations.findUnique.mockResolvedValue(pendingRow() as never);
    await expect(inspectFirmNomination(TOKEN, now)).resolves.toMatchObject({
      ok: true,
      firmName: "Lawful LLP",
      projectTitle: "Terrace refurb",
    });
    nominations.findUnique.mockResolvedValue(null);
    await expect(inspectFirmNomination(TOKEN, now)).resolves.toEqual({
      ok: false,
      problem: "invalid",
    });
    await expect(inspectFirmNomination("short", now)).resolves.toEqual({
      ok: false,
      problem: "invalid",
    });
  });

  it.each([
    [{ status: "NOMINATED" }, "used"],
    [{ status: "WITHDRAWN" }, "withdrawn"],
    [{ expiresAt: new Date("2026-11-28T09:00:00Z") }, "expired"],
    [{ firm: { name: "Lawful LLP", status: "SUSPENDED" } }, "firm"],
  ])("refuses a link that is %o", async (overrides, problem) => {
    nominations.findUnique.mockResolvedValue(pendingRow(overrides) as never);
    await expect(nominateFirmSolicitor(answer, "1.1.1.1", now)).resolves.toEqual({
      ok: false,
      problem,
    });
    expect(inviteSolicitor).not.toHaveBeenCalled();
  });

  it("invites the named person as the appointing Admin and closes the request", async () => {
    nominations.findUnique.mockResolvedValue(
      pendingRow({ appointedDirectlyReason: "Lead's firm cannot act" }) as never,
    );
    vi.mocked(inviteSolicitor).mockResolvedValue({
      ok: true,
      data: {
        solicitorId: APPOINTMENT,
        emailed: true,
        instructed: false,
        devInviteUrl: "http://localhost:3000/invite/solicitor#token=secret",
      },
    });
    const result = await nominateFirmSolicitor(answer, "1.1.1.1", now);
    expect(result).toEqual({ ok: true, instructed: false, emailed: true });
    expect(inviteSolicitor).toHaveBeenCalledWith(
      admin,
      PROJECT,
      {
        email: "sam@lawful.co.uk",
        name: "Sam Solicitor",
        firmId: FIRM,
        overrideReason: "Lead's firm cannot act",
      },
      now,
      { nominationId: NOMINATION },
    );
    expect(nominations.updateMany).toHaveBeenCalledWith({
      where: { id: NOMINATION, status: "PENDING" },
      data: { status: "NOMINATED", nominatedAt: now, appointmentId: APPOINTMENT },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "PROJECT_SOLICITOR_FIRM_NAMED",
        actorUserId: "legacy-admin",
      }),
    );
  });

  it("never hands the Solicitor's own invitation link back to the firm", async () => {
    nominations.findUnique.mockResolvedValue(pendingRow() as never);
    vi.mocked(inviteSolicitor).mockResolvedValue({
      ok: true,
      data: {
        solicitorId: APPOINTMENT,
        emailed: true,
        instructed: false,
        devInviteUrl: "http://localhost:3000/invite/solicitor#token=secret",
      },
    });
    const result = await nominateFirmSolicitor(answer, "1.1.1.1", now);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("keeps the request open when the person can't be appointed", async () => {
    nominations.findUnique.mockResolvedValue(pendingRow() as never);
    vi.mocked(inviteSolicitor).mockResolvedValue({
      ok: false,
      status: 409,
      error:
        "This email belongs to a PropLink account that is not a Solicitor's. Use the Solicitor's work email.",
    });
    const result = await nominateFirmSolicitor(answer, "1.1.1.1", now);
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining("own work email"),
    });
    expect(nominations.updateMany).not.toHaveBeenCalled();
  });

  it("does not leak Admin-only reasons to the firm", async () => {
    nominations.findUnique.mockResolvedValue(pendingRow() as never);
    vi.mocked(inviteSolicitor).mockResolvedValue({
      ok: false,
      status: 409,
      error:
        "The Agent raised a conflict about this firm. Reject the choice, or give a reason to appoint anyway.",
    });
    await expect(nominateFirmSolicitor(answer, "1.1.1.1", now)).resolves.toEqual({
      ok: false,
      problem: "unavailable",
    });
  });

  it("refuses when the appointing Admin is no longer an Admin", async () => {
    nominations.findUnique.mockResolvedValue(pendingRow() as never);
    vi.mocked(db.profile.findUnique).mockResolvedValue({
      role: Role.INVESTOR,
      legacyUserId: "x",
    } as never);
    await expect(nominateFirmSolicitor(answer, "1.1.1.1", now)).resolves.toEqual({
      ok: false,
      problem: "unavailable",
    });
    expect(inviteSolicitor).not.toHaveBeenCalled();
  });

  it("is rate limited and validates the answer", async () => {
    vi.mocked(consumeRateLimits).mockResolvedValueOnce(false);
    await expect(nominateFirmSolicitor(answer, "1.1.1.1", now)).resolves.toEqual({
      ok: false,
      problem: "limited",
    });
    const bad = await nominateFirmSolicitor(
      { ...answer, email: "not-an-email" },
      "1.1.1.1",
      now,
    );
    expect(bad).toMatchObject({ ok: false, message: expect.any(String) });
    expect(nominations.findUnique).not.toHaveBeenCalled();
  });
});
