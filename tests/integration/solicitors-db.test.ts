import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  approvedFirm,
  mandateChain,
  person,
  TERMS,
  type Person,
  retirePeople,
} from "../helpers/project-fixtures";
import { legacyLead } from "../helpers/lead-competition-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return {
    ...actual,
    consumeRateLimits: vi.fn().mockResolvedValue(true),
    appOrigin: () => "http://localhost:3000",
  };
});
vi.mock("@/services/email/mailer", () => ({
  sendProjectEmail: vi.fn().mockResolvedValue(undefined),
  sendSolicitorInviteEmail: vi.fn().mockResolvedValue(undefined),
  sendSolicitorInstructionEmail: vi.fn().mockResolvedValue(undefined),
  isMockMailer: () => true,
}));

import { Role } from "@/generated/prisma/enums";
import { sendSolicitorInviteEmail } from "@/services/email/mailer";
import { setAgentAccountProvisionerForTests } from "@/services/auth/agentAccountProvisioner";
import { createPledge, listProjectPledges } from "@/services/projects/pledges";
import { publishProject } from "@/services/projects/projects";
import {
  acceptSolicitorInvite,
  endSolicitor,
  getSolicitorProject,
  inspectSolicitorInvite,
  inviteSolicitor,
  isProjectSolicitor,
  listMyAppointments,
  resendSolicitorInvite,
  respondToInstruction,
} from "@/services/projects/solicitors";
import {
  answerSolicitorChoice,
  proposeSolicitorFirm,
  solicitorChoiceView,
} from "@/services/projects/solicitorSelection";

/**
 * Phase 4 Task 5 (migration 20261119030000) on the disposable database:
 * Admin-only appointment, one Solicitor per project, the expiring
 * single-use invitation, the database creating exactly one SOLICITOR profile
 * bound to that project, closing on completion, and the RLS matrix proving a
 * Solicitor's session reads only their own project.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
/** These tests appoint without a Lead Investor's choice (S3 has its own). */
const DIRECT = "Test: appointed directly by the Admin";
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  // Stands in for Supabase's Admin API: inserting the Auth user fires the
  // real profile trigger, exactly as in production.
  setAgentAccountProvisionerForTests({
    async createConfirmedUser({ email, signupNonce }) {
      const id = randomUUID();
      await client.query(
        `INSERT INTO auth.users (id, email, raw_user_meta_data)
         VALUES ($1, $2, jsonb_build_object('proplink_signup_nonce', $3::text))`,
        [id, email, signupNonce],
      );
      return { ok: true, authUserId: id };
    },
  });
});

afterAll(async () => {
  if (hasDb) await retirePeople(client);
  setAgentAccountProvisionerForTests(null);
  if (hasDb) await client.end();
});

const as = (p: Person, role: Role) => ({ ...p, role });
const PASSWORD = "Correct-Horse-Battery-9";

async function openProject() {
  const chain = await mandateChain(client);
  const published = await publishProject(
    as(chain.agent, Role.AGENT),
    chain.mandateId,
    TERMS,
  );
  if (!published.ok) throw new Error(published.error);
  const projectId = published.data.projectId;
  // The legacy Solicitor path (ADR-086) applies to projects whose Lead was
  // nominated before ADR-097; ADR-099 rounds are tested on their own.
  const lead = await legacyLead(client, projectId, chain);
  return { ...chain, projectId, lead };
}

/** Invites and accepts; returns the Solicitor as an actor. */
async function appoint(projectId: string, admin: Person, firm?: string) {
  const firmId = firm ?? (await approvedFirm(client, admin));
  const email = `sol-${randomUUID()}@proplink.test`;
  const invited = await inviteSolicitor(as(admin, Role.ADMIN), projectId, {
    email,
    name: "Sam Solicitor",
    firmId,
    overrideReason: DIRECT,
  });
  if (!invited.ok) throw new Error(invited.error);
  const token = new URL(invited.data.devInviteUrl!).hash.replace("#token=", "");
  const accepted = await acceptSolicitorInvite(
    {
      token,
      name: "Sam Solicitor",
      password: PASSWORD,
      acceptTerms: true,
      noConflict: true,
    },
    "127.0.0.1",
  );
  if (!accepted.ok) throw new Error(JSON.stringify(accepted));
  const legacyUserId = `p4-sol-${accepted.authUserId}`;
  await client.query(
    `INSERT INTO public."User" (id, email, name, role) VALUES ($1, $2, 'Sam Solicitor', 'SOLICITOR')`,
    [legacyUserId, email],
  );
  await client.query(`UPDATE public.profiles SET "legacyUserId" = $2 WHERE id = $1`, [
    accepted.authUserId,
    legacyUserId,
  ]);
  return {
    solicitor: { profileId: accepted.authUserId, legacyUserId, role: Role.SOLICITOR },
    solicitorId: accepted.solicitorId,
    token,
    email,
    firmId,
  };
}

/** Runs one query as a signed-in Data API session (role authenticated). */
async function asSession<T>(uid: string | null, sql: string): Promise<T[]> {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL ROLE authenticated");
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [
      uid ?? "",
    ]);
    const { rows } = await client.query(sql);
    return rows as T[];
  } finally {
    await client.query("ROLLBACK");
  }
}

describe.skipIf(!hasDb)("Solicitor accounts (Task 5)", () => {
  it("are appointed only by Admin, one per project, through a single-use invitation", async () => {
    const chain = await openProject();
    const email = `sol-${randomUUID()}@proplink.test`;
    const details = {
      email,
      name: "Sam Solicitor",
      firmId: await approvedFirm(client, chain.admin),
      overrideReason: DIRECT,
    };
    expect(
      await inviteSolicitor(as(chain.agent, Role.AGENT), chain.projectId, details),
    ).toMatchObject({ ok: false, status: 403 });
    const invited = await inviteSolicitor(
      as(chain.admin, Role.ADMIN),
      chain.projectId,
      details,
    );
    expect(invited).toMatchObject({ ok: true, data: { emailed: true } });
    if (!invited.ok) return;
    expect(sendSolicitorInviteEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: email, projectTitle: TERMS.title }),
    );
    // One per project.
    expect(
      await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
        ...details,
        email: `sol-${randomUUID()}@proplink.test`,
      }),
    ).toMatchObject({ ok: false, status: 409 });
    // An email that already has an account cannot be appointed.
    const other = await openProject();
    expect(
      await inviteSolicitor(as(other.admin, Role.ADMIN), other.projectId, {
        ...details,
        email: `p4-${other.agent.profileId}@proplink.test`,
      }),
    ).toMatchObject({ ok: false, status: 409 });

    // Re-send rotates the token: the old link stops working.
    const oldToken = new URL(invited.data.devInviteUrl!).hash.replace("#token=", "");
    const resent = await resendSolicitorInvite(
      as(chain.admin, Role.ADMIN),
      invited.data.solicitorId,
    );
    if (!resent.ok) throw new Error(resent.error);
    const newToken = new URL(resent.data.devInviteUrl!).hash.replace("#token=", "");
    expect(await inspectSolicitorInvite(oldToken)).toEqual({
      ok: false,
      problem: "invalid",
    });
    expect(await inspectSolicitorInvite(newToken)).toEqual({
      ok: true,
      email,
      projectTitle: TERMS.title,
    });

    // Expired invitations are refused.
    await client.query(
      `UPDATE public.project_solicitors SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`,
      [invited.data.solicitorId],
    );
    expect(await inspectSolicitorInvite(newToken)).toEqual({
      ok: false,
      problem: "expired",
    });
    expect(
      await acceptSolicitorInvite(
        {
          token: newToken,
          name: "Sam",
          password: PASSWORD,
          acceptTerms: true,
          noConflict: true,
        },
        "127.0.0.1",
      ),
    ).toEqual({ ok: false, problem: "expired" });

    // Revoke it; a new appointment can then be made.
    expect(
      await endSolicitor(
        as(chain.admin, Role.ADMIN),
        invited.data.solicitorId,
        "Wrong firm",
      ),
    ).toEqual({ ok: true });
    expect(await inspectSolicitorInvite(newToken)).toEqual({
      ok: false,
      problem: "revoked",
    });
  });

  it("creates exactly one SOLICITOR profile bound to the project; the link works once", async () => {
    const chain = await openProject();
    const { solicitor, token } = await appoint(chain.projectId, chain.admin);
    const { rows } = await client.query(
      `SELECT p.role::text AS role, s.status::text AS status, s."projectId"
       FROM public.profiles p JOIN public.project_solicitors s ON s."profileId" = p.id
       WHERE p.id = $1`,
      [solicitor.profileId],
    );
    expect(rows).toEqual([
      { role: "SOLICITOR", status: "ACTIVE", projectId: chain.projectId },
    ]);
    expect(
      await acceptSolicitorInvite(
        { token, name: "Again", password: PASSWORD, acceptTerms: true, noConflict: true },
        "127.0.0.1",
      ),
    ).toEqual({ ok: false, problem: "used" });
    // Without a claim, a new Auth user never becomes SOLICITOR.
    const id = randomUUID();
    await client.query(
      `INSERT INTO auth.users (id, email, raw_user_meta_data)
       VALUES ($1, $2, jsonb_build_object('proplink_signup_nonce', 'forged-nonce'))`,
      [id, `forged-${id}@proplink.test`],
    );
    const forged = await client.query(
      `SELECT role::text AS role FROM public.profiles WHERE id = $1`,
      [id],
    );
    expect(forged.rows[0].role).toBe("BUYER");
    // Database: only Admin appoints, and an appointment cannot move projects.
    const other = await openProject();
    await expect(
      client.query(
        `INSERT INTO public.project_solicitors (id, "projectId", email, name, firm, "tokenHash", "expiresAt", "invitedBy", "updatedAt")
         VALUES ($1, $2, 'x@proplink.test', 'Name', 'Firm', $3, now() + interval '1 day', $4, now())`,
        [randomUUID(), other.projectId, "a".repeat(64), other.agent.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      client.query(
        `UPDATE public.project_solicitors SET "projectId" = $2 WHERE "profileId" = $1`,
        [solicitor.profileId, other.projectId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("scopes the Solicitor to their project and ends access when closed", async () => {
    const a = await openProject();
    const b = await openProject();
    const { solicitor: solA, solicitorId } = await appoint(a.projectId, a.admin);
    const { solicitor: solB } = await appoint(b.projectId, b.admin);
    const investor = await person(client, "INVESTOR");
    // ADR-088: the Lead pledges first, then the co-investor.
    await createPledge(as(a.lead, Role.INVESTOR), a.projectId, "10000", randomUUID());
    await createPledge(as(investor, Role.INVESTOR), a.projectId, "2000", randomUUID());

    expect(await isProjectSolicitor(solA, a.projectId)).toBe(true);
    expect(await isProjectSolicitor(solA, b.projectId)).toBe(false);
    expect((await getSolicitorProject(solA, a.projectId))?.id).toBe(a.projectId);
    expect(await getSolicitorProject(solA, b.projectId)).toBeNull();
    // The service: pledges of their own project only.
    expect((await listProjectPledges(solA, a.projectId))?.length).toBe(2);
    expect(await listProjectPledges(solA, b.projectId)).toBeNull();
    expect(await listProjectPledges(solB, a.projectId)).toBeNull();

    // RLS matrix (exit gate): each session sees only what its policy allows.
    const projects = (uid: string | null) =>
      asSession<{ id: string }>(uid, `SELECT id FROM public.investor_projects`);
    const pledges = (uid: string | null) =>
      asSession<{ projectId: string }>(
        uid,
        `SELECT "projectId" FROM public.project_pledges`,
      );
    expect((await projects(solA.profileId)).map((row) => row.id)).toEqual([a.projectId]);
    expect((await projects(solB.profileId)).map((row) => row.id)).toEqual([b.projectId]);
    expect(
      (await pledges(solA.profileId)).every((row) => row.projectId === a.projectId),
    ).toBe(true);
    expect(await pledges(solB.profileId)).toEqual([]);
    for (const other of [investor, a.agent, a.admin, a.landlord, a.lead]) {
      expect(await projects(other.profileId)).toEqual([]);
      expect(await pledges(other.profileId)).toEqual([]);
    }
    expect(await projects(null)).toEqual([]);
    // Nobody writes through the Data API, not even the Solicitor.
    await expect(
      asSession(
        solA.profileId,
        `UPDATE public.investor_projects SET title = 'Changed by solicitor' WHERE true`,
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      asSession(solA.profileId, `SELECT id FROM public.project_solicitors`),
    ).rejects.toMatchObject({ code: "42501" });

    // Closing (project completion): no more actions and no database access;
    // the records stay readable in the app (Brief v3.0 §4 step 14).
    expect(
      await endSolicitor(as(a.admin, Role.ADMIN), solicitorId, "Project completed"),
    ).toEqual({ ok: true });
    expect(await isProjectSolicitor(solA, a.projectId)).toBe(false);
    expect((await getSolicitorProject(solA, a.projectId))?.readOnly).toBe(true);
    expect(await listProjectPledges(solA, a.projectId)).not.toBeNull();
    expect(await getSolicitorProject(solA, b.projectId)).toBeNull();
    expect(await projects(solA.profileId)).toEqual([]);
    // And it cannot be reopened.
    await expect(
      client.query(
        `UPDATE public.project_solicitors SET status = 'ACTIVE', "endedAt" = NULL,
         "endedBy" = NULL, "endedReason" = NULL WHERE id = $1`,
        [solicitorId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

/** Adds a PENDING firm in SQL (the Admin service is unit-tested). */
async function pendingFirm(admin: Person, sra: string | null = null) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.solicitor_firms (id, name, "sraNumber", "createdBy", "updatedAt")
     VALUES ($1, 'Pending & Partners', $2, $3, now())`,
    [id, sra, admin.profileId],
  );
  return id;
}

const randomSra = () => String(10_000_000 + Math.floor(Math.random() * 89_999_999));

describe.skipIf(!hasDb)("Solicitor firm panel (ADR-086)", () => {
  it("lets only Admins add and check firms, through the allowed steps", async () => {
    const chain = await openProject();
    // Only an Admin adds a firm, and it starts unchecked.
    await expect(
      client.query(
        `INSERT INTO public.solicitor_firms (id, name, "createdBy", "updatedAt")
         VALUES ($1, 'Agent Law', $2, now())`,
        [randomUUID(), chain.agent.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      client.query(
        `INSERT INTO public.solicitor_firms (id, name, status, "sraNumber", "checkedAt", "checkedBy", "checkNote", "createdBy", "updatedAt")
         VALUES ($1, 'Fast Law', 'APPROVED', $2, now(), $3, 'skip', $3, now())`,
        [randomUUID(), randomSra(), chain.admin.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // Approving needs an SRA number and a recorded check by an Admin.
    const firmId = await pendingFirm(chain.admin);
    await expect(
      client.query(
        `UPDATE public.solicitor_firms SET status = 'APPROVED', "checkedAt" = now(),
           "checkedBy" = $2, "checkNote" = 'Checked' WHERE id = $1`,
        [firmId, chain.admin.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const sra = randomSra();
    await client.query(
      `UPDATE public.solicitor_firms SET "sraNumber" = $2 WHERE id = $1`,
      [firmId, sra],
    );
    await expect(
      client.query(
        `UPDATE public.solicitor_firms SET status = 'APPROVED', "checkedAt" = now(),
           "checkedBy" = $2, "checkNote" = 'Checked' WHERE id = $1`,
        [firmId, chain.agent.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await client.query(
      `UPDATE public.solicitor_firms SET status = 'APPROVED', "checkedAt" = now(),
         "checkedBy" = $2, "checkNote" = 'Checked' WHERE id = $1`,
      [firmId, chain.admin.profileId],
    );
    // One firm per SRA number.
    await expect(pendingFirm(chain.admin, sra)).rejects.toMatchObject({ code: "23505" });
    // A new SRA number on an approved firm must go back for checking.
    await expect(
      client.query(`UPDATE public.solicitor_firms SET "sraNumber" = $2 WHERE id = $1`, [
        firmId,
        randomSra(),
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    // Firms are never deleted.
    await expect(
      client.query(`DELETE FROM public.solicitor_firms WHERE id = $1`, [firmId]),
    ).rejects.toBeTruthy();
    // Nobody reads firms through the Data API.
    const seen = await asSession<{ id: string }>(
      chain.admin.profileId,
      `SELECT id FROM public.solicitor_firms`,
    ).catch(() => []);
    expect(seen).toEqual([]);
  });

  it("appoints only from an approved firm, and takes the firm's name", async () => {
    const chain = await openProject();
    const pending = await pendingFirm(chain.admin, randomSra());
    const details = {
      email: `sol-${randomUUID()}@proplink.test`,
      name: "Sam Solicitor",
    };
    expect(
      await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
        ...details,
        firmId: pending,
        overrideReason: DIRECT,
      }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(
      await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
        ...details,
        firmId: "not-a-uuid",
      }),
    ).toMatchObject({ ok: false, status: 400 });
    // The database refuses too, whatever the service sends.
    await expect(
      client.query(
        `INSERT INTO public.project_solicitors (id, "projectId", email, name, firm, "firmId", "tokenHash", "expiresAt", "invitedBy", "updatedAt")
         VALUES ($1, $2, 'x@proplink.test', 'Name', 'Firm', $3, $4, now() + interval '1 day', $5, now())`,
        [randomUUID(), chain.projectId, pending, "b".repeat(64), chain.admin.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    const approved = await approvedFirm(client, chain.admin, "Proper Law LLP");
    const invited = await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
      ...details,
      firmId: approved,
      overrideReason: DIRECT,
    });
    if (!invited.ok) throw new Error(invited.error);
    const { rows } = await client.query(
      `SELECT firm, "firmId" FROM public.project_solicitors WHERE id = $1`,
      [invited.data.solicitorId],
    );
    expect(rows[0]).toEqual({ firm: "Proper Law LLP", firmId: approved });
    // An appointment never moves firm.
    const another = await approvedFirm(client, chain.admin);
    await expect(
      client.query(`UPDATE public.project_solicitors SET "firmId" = $2 WHERE id = $1`, [
        invited.data.solicitorId,
        another,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("blocks a suspended firm's invitations and refuses to remove a firm in use", async () => {
    const chain = await openProject();
    const firmId = await approvedFirm(client, chain.admin);
    const invited = await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
      email: `sol-${randomUUID()}@proplink.test`,
      name: "Sam Solicitor",
      firmId,
      overrideReason: DIRECT,
    });
    if (!invited.ok) throw new Error(invited.error);
    const token = new URL(invited.data.devInviteUrl!).hash.replace("#token=", "");
    await client.query(
      `UPDATE public.solicitor_firms SET status = 'SUSPENDED', "statusReason" = 'SRA notice',
         "statusChangedAt" = now(), "statusChangedBy" = $2 WHERE id = $1`,
      [firmId, chain.admin.profileId],
    );
    expect(await inspectSolicitorInvite(token)).toEqual({ ok: false, problem: "firm" });
    expect(
      await acceptSolicitorInvite(
        {
          token,
          name: "Sam Solicitor",
          password: PASSWORD,
          acceptTerms: true,
          noConflict: true,
        },
        "127.0.0.1",
      ),
    ).toEqual({ ok: false, problem: "firm" });
    expect(
      await resendSolicitorInvite(as(chain.admin, Role.ADMIN), invited.data.solicitorId),
    ).toMatchObject({ ok: false, status: 409 });
    // The database refuses removal while the invitation is live.
    await expect(
      client.query(
        `UPDATE public.solicitor_firms SET status = 'REMOVED', "statusReason" = 'Gone',
           "statusChangedAt" = now(), "statusChangedBy" = $2 WHERE id = $1`,
        [firmId, chain.admin.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    // Once the invitation is revoked the firm can be removed, for good.
    expect(
      await endSolicitor(
        as(chain.admin, Role.ADMIN),
        invited.data.solicitorId,
        "Firm suspended",
      ),
    ).toEqual({ ok: true });
    await client.query(
      `UPDATE public.solicitor_firms SET status = 'REMOVED', "statusReason" = 'Gone',
         "statusChangedAt" = now(), "statusChangedBy" = $2 WHERE id = $1`,
      [firmId, chain.admin.profileId],
    );
    await expect(
      client.query(
        `UPDATE public.solicitor_firms SET name = 'Back again' WHERE id = $1`,
        [firmId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe.skipIf(!hasDb)("One Solicitor login across projects (ADR-086 S2)", () => {
  it("instructs an existing account in the app; access is per project", async () => {
    const a = await openProject();
    const b = await openProject();
    const c = await openProject();
    const { solicitor, email, firmId, solicitorId } = await appoint(a.projectId, a.admin);

    // Project B: the same person, same firm, offered in the app (no link).
    const instructed = await inviteSolicitor(as(b.admin, Role.ADMIN), b.projectId, {
      email,
      name: "Sam Solicitor",
      firmId,
      overrideReason: DIRECT,
    });
    expect(instructed).toMatchObject({ ok: true, data: { instructed: true } });
    if (!instructed.ok) return;
    expect(instructed.data.devInviteUrl).toBeUndefined();
    const { rows } = await client.query(
      `SELECT "profileId", "tokenHash", status::text AS status FROM public.project_solicitors WHERE id = $1`,
      [instructed.data.solicitorId],
    );
    expect(rows[0]).toEqual({
      profileId: solicitor.profileId,
      tokenHash: null,
      status: "INVITED",
    });
    // Before accepting: no access to B.
    expect(await isProjectSolicitor(solicitor, b.projectId)).toBe(false);
    const mine = await listMyAppointments(solicitor);
    expect(mine?.pending.map((row) => row.project.id)).toEqual([b.projectId]);
    expect(mine?.active.map((row) => row.project.id)).toEqual([a.projectId]);

    // Someone else cannot answer it.
    const stranger = await person(client, "SOLICITOR", { kyc: false });
    expect(
      await respondToInstruction(
        as(stranger, Role.SOLICITOR),
        instructed.data.solicitorId,
        { accept: true, noConflict: true },
      ),
    ).toMatchObject({ ok: false, status: 404 });

    expect(
      await respondToInstruction(solicitor, instructed.data.solicitorId, {
        accept: true,
        noConflict: true,
      }),
    ).toEqual({ ok: true, data: { projectId: b.projectId } });
    expect(await isProjectSolicitor(solicitor, a.projectId)).toBe(true);
    expect(await isProjectSolicitor(solicitor, b.projectId)).toBe(true);
    expect(await isProjectSolicitor(solicitor, c.projectId)).toBe(false);
    expect(await getSolicitorProject(solicitor, c.projectId)).toBeNull();

    // RLS: A and B, never C.
    const projects = async () =>
      (
        await asSession<{ id: string }>(
          solicitor.profileId,
          `SELECT id FROM public.investor_projects`,
        )
      )
        .map((row) => row.id)
        .sort();
    expect(await projects()).toEqual([a.projectId, b.projectId].sort());

    // Closing A ends access to A only.
    expect(
      await endSolicitor(as(a.admin, Role.ADMIN), solicitorId, "Project completed"),
    ).toEqual({ ok: true });
    expect(await isProjectSolicitor(solicitor, a.projectId)).toBe(false);
    expect(await isProjectSolicitor(solicitor, b.projectId)).toBe(true);
    expect(await projects()).toEqual([b.projectId]);
  });

  it("keeps a person to one firm, and colleagues out of each other's projects", async () => {
    const a = await openProject();
    const b = await openProject();
    const { solicitor, email, firmId } = await appoint(a.projectId, a.admin);
    const otherFirm = await approvedFirm(client, b.admin, "Other Law LLP");
    expect(
      await inviteSolicitor(as(b.admin, Role.ADMIN), b.projectId, {
        email,
        name: "Sam Solicitor",
        firmId: otherFirm,
        overrideReason: DIRECT,
      }),
    ).toMatchObject({ ok: false, status: 409 });
    // The database refuses it too.
    await expect(
      client.query(
        `INSERT INTO public.project_solicitors (id, "projectId", "profileId", email, name, firm, "firmId", "expiresAt", "invitedBy", "appointedDirectlyReason", "updatedAt")
         VALUES ($1, $2, $3, $4, 'Sam', 'x', $5, now() + interval '1 day', $6, 'Direct', now())`,
        [
          randomUUID(),
          b.projectId,
          solicitor.profileId,
          email,
          otherFirm,
          b.admin.profileId,
        ],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    // An instruction cannot carry a link, and a new invitation must.
    await expect(
      client.query(
        `INSERT INTO public.project_solicitors (id, "projectId", email, name, firm, "firmId", "expiresAt", "invitedBy", "appointedDirectlyReason", "updatedAt")
         VALUES ($1, $2, 'nolink@proplink.test', 'Sam', 'x', $3, now() + interval '1 day', $4, 'Direct', now())`,
        [randomUUID(), b.projectId, otherFirm, b.admin.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // A colleague at the same firm, on project B, sees only B.
    const { solicitor: colleague } = await appoint(b.projectId, b.admin, firmId);
    const seen = await asSession<{ id: string }>(
      colleague.profileId,
      `SELECT id FROM public.investor_projects`,
    );
    expect(seen.map((row) => row.id)).toEqual([b.projectId]);
    expect(await isProjectSolicitor(colleague, a.projectId)).toBe(false);
  });

  it("lets the Solicitor decline, and only Admins end anything else", async () => {
    const a = await openProject();
    const b = await openProject();
    const { solicitor, email, firmId } = await appoint(a.projectId, a.admin);
    const instructed = await inviteSolicitor(as(b.admin, Role.ADMIN), b.projectId, {
      email,
      name: "Sam Solicitor",
      firmId,
      overrideReason: DIRECT,
    });
    if (!instructed.ok) throw new Error(instructed.error);
    expect(
      await respondToInstruction(solicitor, instructed.data.solicitorId, {
        accept: false,
        reason: "Conflict of interest",
      }),
    ).toMatchObject({ ok: true });
    const { rows } = await client.query(
      `SELECT status::text AS status, "endedBy" FROM public.project_solicitors WHERE id = $1`,
      [instructed.data.solicitorId],
    );
    expect(rows[0]).toEqual({ status: "REVOKED", endedBy: solicitor.profileId });
    // A new Solicitor can now be appointed to B.
    const replaced = await appoint(b.projectId, b.admin);
    expect(await isProjectSolicitor(replaced.solicitor, b.projectId)).toBe(true);
    // A Solicitor cannot close their own active appointment in the database.
    await expect(
      client.query(
        `UPDATE public.project_solicitors SET status = 'CLOSED', "endedAt" = now(),
           "endedBy" = $2, "endedReason" = 'Leaving' WHERE "projectId" = $1 AND status = 'ACTIVE'`,
        [a.projectId, solicitor.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe.skipIf(!hasDb)("The Lead Investor chooses the firm (ADR-086 S3)", () => {
  it("runs choice → agent answer → appointment → confirmed acceptance", async () => {
    const chain = await openProject();
    const firmId = await approvedFirm(client, chain.admin, "Chosen Law LLP");
    const lead = as(chain.lead, Role.INVESTOR);

    // The Agent cannot choose; the Lead Investor can.
    expect(
      await proposeSolicitorFirm(as(chain.agent, Role.AGENT), chain.projectId, {
        firmId,
        hasLink: false,
      }),
    ).toMatchObject({ ok: false, status: 403 });
    const chosen = await proposeSolicitorFirm(lead, chain.projectId, {
      firmId,
      hasLink: false,
      note: "Experienced in joint ventures",
    });
    if (!chosen.ok) throw new Error(chosen.error);
    // One open choice per project.
    expect(
      await proposeSolicitorFirm(lead, chain.projectId, { firmId, hasLink: false }),
    ).toMatchObject({ ok: false, status: 409 });

    // Without a reason, only the chosen firm can be appointed.
    const otherFirm = await approvedFirm(client, chain.admin);
    expect(
      await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
        email: `sol-${randomUUID()}@proplink.test`,
        name: "Sam Solicitor",
        firmId: otherFirm,
      }),
    ).toMatchObject({ ok: false, status: 409 });

    expect(
      await answerSolicitorChoice(as(chain.agent, Role.AGENT), chosen.data.selectionId, {
        response: "NO_LINK",
      }),
    ).toEqual({ ok: true });

    const email = `sol-${randomUUID()}@proplink.test`;
    const invited = await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, {
      email,
      name: "Sam Solicitor",
      firmId,
    });
    if (!invited.ok) throw new Error(invited.error);
    const { rows } = await client.query(
      `SELECT status::text AS status, "appointmentId" FROM public.solicitor_selections WHERE id = $1`,
      [chosen.data.selectionId],
    );
    expect(rows[0]).toEqual({
      status: "APPOINTED",
      appointmentId: invited.data.solicitorId,
    });

    // Accepting needs the conflict confirmation; the quote is kept in pence.
    const token = new URL(invited.data.devInviteUrl!).hash.replace("#token=", "");
    expect(
      await acceptSolicitorInvite(
        { token, name: "Sam Solicitor", password: PASSWORD, acceptTerms: true },
        "127.0.0.1",
      ),
    ).toMatchObject({ ok: false });
    const accepted = await acceptSolicitorInvite(
      {
        token,
        name: "Sam Solicitor",
        password: PASSWORD,
        acceptTerms: true,
        noConflict: true,
        feeQuote: "3,000",
        feeQuoteNote: "Fixed fee",
      },
      "127.0.0.1",
    );
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));
    const quote = await client.query(
      `SELECT "feeQuoteGBP"::text AS pence, "conflictConfirmedAt" IS NOT NULL AS confirmed
       FROM public.project_solicitors WHERE id = $1`,
      [invited.data.solicitorId],
    );
    expect(quote.rows[0]).toEqual({ pence: "300000", confirmed: true });
    // The quote is fixed once accepted.
    await expect(
      client.query(
        `UPDATE public.project_solicitors SET "feeQuoteGBP" = 1 WHERE id = $1`,
        [invited.data.solicitorId],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // The Lead Investor and Agent see the quote; another investor sees only the firm.
    const leadView = await solicitorChoiceView(lead, chain.projectId);
    expect(leadView?.appointment?.feeQuote).toBe("£3,000.00");
    const stranger = await person(client, "INVESTOR");
    const publicView = await solicitorChoiceView(
      as(stranger, Role.INVESTOR),
      chain.projectId,
    );
    expect(publicView?.appointment).toMatchObject({
      firm: "Chosen Law LLP",
      feeQuote: null,
    });
    expect(publicView?.selection).toBeNull();
  });

  it("needs a reason to appoint over a raised conflict", async () => {
    const chain = await openProject();
    const firmId = await approvedFirm(client, chain.admin);
    const chosen = await proposeSolicitorFirm(
      as(chain.lead, Role.INVESTOR),
      chain.projectId,
      {
        firmId,
        hasLink: true,
        linkNote: "I used them for my own purchase",
      },
    );
    if (!chosen.ok) throw new Error(chosen.error);
    expect(
      await answerSolicitorChoice(as(chain.agent, Role.AGENT), chosen.data.selectionId, {
        response: "CONFLICT",
        note: "The firm is acting against me in another matter",
      }),
    ).toEqual({ ok: true });
    // The Agent answers only once.
    expect(
      await answerSolicitorChoice(as(chain.agent, Role.AGENT), chosen.data.selectionId, {
        response: "NO_LINK",
      }),
    ).toMatchObject({ ok: false, status: 409 });
    const details = {
      email: `sol-${randomUUID()}@proplink.test`,
      name: "Sam Solicitor",
      firmId,
    };
    expect(
      await inviteSolicitor(as(chain.admin, Role.ADMIN), chain.projectId, details),
    ).toMatchObject({ ok: false, status: 409 });
    // The database refuses it too, whatever the service sends.
    await expect(
      client.query(
        `INSERT INTO public.project_solicitors (id, "projectId", email, name, firm, "firmId", "tokenHash", "expiresAt", "invitedBy", "updatedAt")
         VALUES ($1, $2, 'x@proplink.test', 'Name', 'Firm', $3, $4, now() + interval '1 day', $5, now())`,
        [randomUUID(), chain.projectId, firmId, "c".repeat(64), chain.admin.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const appointed = await inviteSolicitor(
      as(chain.admin, Role.ADMIN),
      chain.projectId,
      {
        ...details,
        overrideReason: "Reviewed: the other matter is closed",
      },
    );
    expect(appointed.ok).toBe(true);
  });

  it("guards the choice in the database", async () => {
    const chain = await openProject();
    const firmId = await approvedFirm(client, chain.admin);
    // Only the Lead Investor proposes.
    await expect(
      client.query(
        `INSERT INTO public.solicitor_selections (id, "projectId", "firmId", "proposedBy", "leadHasLink", "updatedAt")
         VALUES ($1, $2, $3, $4, false, now())`,
        [randomUUID(), chain.projectId, firmId, chain.agent.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const chosen = await proposeSolicitorFirm(
      as(chain.lead, Role.INVESTOR),
      chain.projectId,
      {
        firmId,
        hasLink: false,
      },
    );
    if (!chosen.ok) throw new Error(chosen.error);
    // Nobody else answers for the Agent, and a choice is never rewritten.
    await expect(
      client.query(
        `UPDATE public.solicitor_selections SET "agentResponse" = 'NO_LINK',
           "agentRespondedAt" = now(), "agentRespondedBy" = $2 WHERE id = $1`,
        [chosen.data.selectionId, chain.lead.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      client.query(`UPDATE public.solicitor_selections SET "firmId" = $2 WHERE id = $1`, [
        chosen.data.selectionId,
        await approvedFirm(client, chain.admin),
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    // Only an Admin rejects; never deleted.
    await expect(
      client.query(
        `UPDATE public.solicitor_selections SET status = 'REJECTED', "decidedAt" = now(),
           "decidedBy" = $2, "decisionNote" = 'No' WHERE id = $1`,
        [chosen.data.selectionId, chain.agent.profileId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      client.query(`DELETE FROM public.solicitor_selections WHERE id = $1`, [
        chosen.data.selectionId,
      ]),
    ).rejects.toBeTruthy();
    // Nobody reads choices through the Data API.
    await expect(
      asSession(chain.lead.profileId, `SELECT id FROM public.solicitor_selections`),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
