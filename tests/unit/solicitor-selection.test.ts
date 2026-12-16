import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    investorProject: { findUnique: vi.fn() },
    solicitorFirm: { findUnique: vi.fn(), findMany: vi.fn() },
    projectSolicitor: { count: vi.fn(), findFirst: vi.fn() },
    solicitorSelection: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    solicitorCompetition: { count: vi.fn().mockResolvedValue(0) },
  },
}));
// ADR-099: these tests cover the legacy choice; no Solicitor round applies.
vi.mock("@/services/projects/solicitorCompetition", () => ({
  currentSolicitorRound: vi.fn().mockResolvedValue(null),
  isSolicitorStage: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/admin/permissions", () => ({ hasAdminPermission: vi.fn() }));
vi.mock("@/services/email/mailer", () => ({ sendSolicitorChoiceEmail: vi.fn() }));
vi.mock("@/services/landlord/marketplace", () => ({
  notifyProfile: vi.fn(),
  formatPence: vi.fn(),
}));
vi.mock("@/services/landlord/announcements", () => ({ announceSafely: vi.fn() }));

import { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import { notifyProfile } from "@/services/landlord/marketplace";
import {
  answerSolicitorChoice,
  proposeSolicitorFirm,
  rejectSolicitorChoice,
  solicitorChoiceView,
  withdrawSolicitorChoice,
} from "@/services/projects/solicitorSelection";

/**
 * ADR-086 Phase S3 (OD-41): the Lead Investor chooses an approved firm and
 * declares any link; the Agent answers once (no link, or an explained
 * conflict) and cannot choose; the Admin turns a choice down with a reason;
 * investors see only the appointed firm, never the fee quote.
 */
const PROJECT = "abababab-abab-4bab-8bab-abababababab";
const FIRM = "0b6f1c1e-3d2a-4c55-9e0b-6a1f2b3c4d5e";
const CHOICE = "99999999-9999-4999-8999-999999999999";
const lead = {
  profileId: "33333333-3333-4333-8333-333333333333",
  legacyUserId: "legacy-lead",
  role: Role.INVESTOR,
};
const agent = {
  profileId: "44444444-4444-4444-8444-444444444444",
  legacyUserId: "legacy-agent",
  role: Role.AGENT,
};
const admin = {
  profileId: "11111111-1111-4111-8111-111111111111",
  legacyUserId: "legacy-admin",
  role: Role.ADMIN,
};
const project = {
  id: PROJECT,
  title: "Terrace refurb",
  status: "FUNDED",
  agentId: agent.profileId,
  leadInvestorId: lead.profileId,
};
const now = new Date("2026-11-27T10:00:00Z");
const choices = vi.mocked(db.solicitorSelection);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db.investorProject.findUnique).mockResolvedValue(project as never);
  vi.mocked(db.solicitorFirm.findUnique).mockResolvedValue({
    name: "Lawful LLP",
    status: "APPROVED",
  } as never);
  vi.mocked(db.projectSolicitor.count).mockResolvedValue(0);
  choices.create.mockResolvedValue({} as never);
  choices.updateMany.mockResolvedValue({ count: 1 });
  vi.mocked(hasAdminPermission).mockResolvedValue(true);
});

describe("the Lead Investor chooses", () => {
  it("records the firm, the declaration and tells the Agent", async () => {
    const result = await proposeSolicitorFirm(lead, PROJECT, {
      firmId: FIRM,
      hasLink: false,
      note: "Used them before on two deals",
    });
    expect(result.ok).toBe(true);
    expect(choices.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: PROJECT,
        firmId: FIRM,
        proposedBy: lead.profileId,
        leadHasLink: false,
        leadLinkNote: null,
        note: "Used them before on two deals",
      }),
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SOLICITOR_FIRM_CHOSEN" }),
    );
    expect(notifyProfile).toHaveBeenCalledWith(
      agent.profileId,
      "project.solicitor",
      expect.any(Function),
    );
  });

  it("needs a description of a declared link", async () => {
    expect(
      await proposeSolicitorFirm(lead, PROJECT, { firmId: FIRM, hasLink: true }),
    ).toMatchObject({ ok: false, status: 400 });
    await proposeSolicitorFirm(lead, PROJECT, {
      firmId: FIRM,
      hasLink: true,
      linkNote: "My cousin is a partner",
    });
    expect(choices.create.mock.calls[0]![0].data).toMatchObject({
      leadHasLink: true,
      leadLinkNote: "My cousin is a partner",
    });
  });

  it("is only for this project's Lead Investor", async () => {
    expect(
      await proposeSolicitorFirm(
        { ...lead, profileId: "55555555-5555-4555-8555-555555555555" },
        PROJECT,
        { firmId: FIRM, hasLink: false },
      ),
    ).toMatchObject({ status: 403 });
    expect(
      await proposeSolicitorFirm({ ...agent }, PROJECT, { firmId: FIRM, hasLink: false }),
    ).toMatchObject({ status: 403 });
    expect(choices.create).not.toHaveBeenCalled();
  });

  it("only from approved firms, while there is no Solicitor and the project is live", async () => {
    vi.mocked(db.solicitorFirm.findUnique).mockResolvedValue({
      name: "X",
      status: "SUSPENDED",
    } as never);
    expect(
      await proposeSolicitorFirm(lead, PROJECT, { firmId: FIRM, hasLink: false }),
    ).toMatchObject({ status: 409 });
    vi.mocked(db.solicitorFirm.findUnique).mockResolvedValue({
      name: "X",
      status: "APPROVED",
    } as never);
    vi.mocked(db.projectSolicitor.count).mockResolvedValue(1);
    expect(
      await proposeSolicitorFirm(lead, PROJECT, { firmId: FIRM, hasLink: false }),
    ).toMatchObject({ status: 409 });
    vi.mocked(db.investorProject.findUnique).mockResolvedValue({
      ...project,
      status: "SOLD",
    } as never);
    expect(
      await proposeSolicitorFirm(lead, PROJECT, { firmId: FIRM, hasLink: false }),
    ).toMatchObject({ status: 409 });
    expect(choices.create).not.toHaveBeenCalled();
  });

  it("reports a second open choice", async () => {
    choices.create.mockRejectedValue({ code: "23505", message: "dup" });
    expect(
      await proposeSolicitorFirm(lead, PROJECT, { firmId: FIRM, hasLink: false }),
    ).toMatchObject({ status: 409, error: expect.stringMatching(/open choice/) });
  });

  it("withdraws only their own open choice", async () => {
    choices.findUniqueOrThrow.mockResolvedValue({ projectId: PROJECT } as never);
    expect(await withdrawSolicitorChoice(lead, CHOICE, now)).toEqual({ ok: true });
    expect(choices.updateMany).toHaveBeenCalledWith({
      where: { id: CHOICE, proposedBy: lead.profileId, status: "PROPOSED" },
      data: { status: "WITHDRAWN", decidedAt: now, decidedBy: lead.profileId },
    });
    choices.updateMany.mockResolvedValue({ count: 0 });
    expect(await withdrawSolicitorChoice(lead, CHOICE, now)).toMatchObject({
      status: 409,
    });
  });
});

describe("the Agent answers", () => {
  const row = {
    projectId: PROJECT,
    proposedBy: lead.profileId,
    firm: { name: "Lawful LLP" },
    project: { agentId: agent.profileId, title: "Terrace refurb" },
  };

  it("confirms no link", async () => {
    choices.findUnique.mockResolvedValue(row as never);
    expect(
      await answerSolicitorChoice(agent, CHOICE, { response: "NO_LINK" }, now),
    ).toEqual({ ok: true });
    expect(choices.updateMany).toHaveBeenCalledWith({
      where: { id: CHOICE, status: "PROPOSED", agentResponse: null },
      data: {
        agentResponse: "NO_LINK",
        agentNote: null,
        agentRespondedAt: now,
        agentRespondedBy: agent.profileId,
      },
    });
    expect(notifyProfile).not.toHaveBeenCalled();
  });

  it("raises an explained conflict, and the Lead Investor is told", async () => {
    choices.findUnique.mockResolvedValue(row as never);
    expect(
      await answerSolicitorChoice(agent, CHOICE, { response: "CONFLICT", note: "short" }),
    ).toMatchObject({ status: 400 });
    expect(
      await answerSolicitorChoice(
        agent,
        CHOICE,
        { response: "CONFLICT", note: "The firm acts for me personally on my house" },
        now,
      ),
    ).toEqual({ ok: true });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "SOLICITOR_CHOICE_CONFLICT_RAISED" }),
    );
    expect(notifyProfile).toHaveBeenCalledWith(
      lead.profileId,
      "project.solicitor",
      expect.any(Function),
    );
  });

  it("is only for this project's Agent, and only once", async () => {
    choices.findUnique.mockResolvedValue({
      ...row,
      project: { ...row.project, agentId: "66666666-6666-4666-8666-666666666666" },
    } as never);
    expect(
      await answerSolicitorChoice(agent, CHOICE, { response: "NO_LINK" }),
    ).toMatchObject({ status: 404 });
    expect(
      await answerSolicitorChoice(lead, CHOICE, { response: "NO_LINK" }),
    ).toMatchObject({ status: 403 });
    choices.findUnique.mockResolvedValue(row as never);
    choices.updateMany.mockResolvedValue({ count: 0 });
    expect(
      await answerSolicitorChoice(agent, CHOICE, { response: "NO_LINK" }),
    ).toMatchObject({ status: 409 });
  });
});

describe("the Admin turns a choice down", () => {
  it("needs Solicitor management and a reason", async () => {
    vi.mocked(hasAdminPermission).mockResolvedValue(false);
    expect(await rejectSolicitorChoice(admin, CHOICE, "Not suitable")).toMatchObject({
      status: 403,
    });
    vi.mocked(hasAdminPermission).mockResolvedValue(true);
    expect(await rejectSolicitorChoice(admin, CHOICE, "")).toMatchObject({
      status: 400,
    });
    choices.findUniqueOrThrow.mockResolvedValue({
      projectId: PROJECT,
      proposedBy: lead.profileId,
      firm: { name: "Lawful LLP" },
      project: { title: "Terrace refurb" },
    } as never);
    expect(
      await rejectSolicitorChoice(admin, CHOICE, "The agent's conflict is real", now),
    ).toEqual({ ok: true });
    expect(choices.updateMany).toHaveBeenCalledWith({
      where: { id: CHOICE, status: "PROPOSED" },
      data: {
        status: "REJECTED",
        decidedAt: now,
        decidedBy: admin.profileId,
        decisionNote: "The agent's conflict is real",
      },
    });
    expect(notifyProfile).toHaveBeenCalledWith(
      lead.profileId,
      "project.solicitor",
      expect.any(Function),
    );
  });
});

describe("who sees what", () => {
  const appointment = {
    id: "a",
    status: "ACTIVE",
    firm: "Lawful LLP",
    conflictConfirmedAt: now,
    feeQuoteGBP: BigInt(250000),
    feeQuoteNote: "Fixed fee",
    appointedDirectlyReason: null,
    firmRecord: { sraNumber: "612345" },
  };

  it("investors see only the firm, never the quote or declarations", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue(appointment as never);
    const view = await solicitorChoiceView(
      { ...lead, profileId: "77777777-7777-4777-8777-777777777777" },
      PROJECT,
    );
    expect(view).toEqual({
      role: "INVESTOR",
      appointment: {
        firm: "Lawful LLP",
        sraNumber: "612345",
        accepted: true,
        conflictConfirmed: false,
        feeQuote: null,
        feeQuoteNote: null,
        appointedDirectly: null,
      },
      selection: null,
      firms: [],
      canChoose: false,
    });
    expect(choices.findFirst).not.toHaveBeenCalled();
  });

  it("the Lead Investor, Agent and Admin see the quote", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue(appointment as never);
    choices.findFirst.mockResolvedValue(null);
    for (const viewer of [lead, agent, admin]) {
      const view = await solicitorChoiceView(viewer, PROJECT);
      expect(view?.appointment?.feeQuote).toBe("£2,500.00");
    }
  });

  it("hides the project from strangers and other agents", async () => {
    expect(
      await solicitorChoiceView(
        { ...agent, profileId: "88888888-8888-4888-8888-888888888888" },
        PROJECT,
      ),
    ).toBeNull();
    vi.mocked(db.investorProject.findUnique).mockResolvedValue({
      ...project,
      status: "DRAFT",
    } as never);
    expect(
      await solicitorChoiceView(
        { ...lead, profileId: "77777777-7777-4777-8777-777777777777" },
        PROJECT,
      ),
    ).toBeNull();
    expect(
      await solicitorChoiceView({ ...agent, role: Role.LANDLORD }, PROJECT),
    ).toBeNull();
  });

  it("the Lead Investor may choose only when there is no Solicitor or open choice", async () => {
    vi.mocked(db.projectSolicitor.findFirst).mockResolvedValue(null);
    vi.mocked(db.solicitorFirm.findMany).mockResolvedValue([
      { id: FIRM, name: "Lawful LLP", sraNumber: "612345" },
    ] as never);
    choices.findFirst.mockResolvedValue(null);
    expect((await solicitorChoiceView(lead, PROJECT))?.canChoose).toBe(true);
    choices.findFirst.mockResolvedValue({ status: "PROPOSED" } as never);
    expect((await solicitorChoiceView(lead, PROJECT))?.canChoose).toBe(false);
    choices.findFirst.mockResolvedValue({ status: "REJECTED" } as never);
    expect((await solicitorChoiceView(lead, PROJECT))?.canChoose).toBe(true);
    expect((await solicitorChoiceView(agent, PROJECT))?.canChoose).toBe(false);
  });
});
