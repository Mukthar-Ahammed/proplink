import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fundedProject } from "../helpers/project-flow";
import {
  activeSolicitor,
  person,
  retirePeople,
  subscribe,
  type Person,
} from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/email/mailer")>();
  return Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" && key.startsWith("send")
        ? vi.fn().mockResolvedValue({ sent: true })
        : value,
    ]),
  );
});

import { Role } from "@/generated/prisma/enums";
import {
  canMessageSolicitor,
  decideThreads,
  ensureSolicitorThread,
  listThreadsFor,
  solicitorChatParties,
  threadAccess,
} from "@/services/chat/threads";
import { endSolicitor } from "@/services/projects/solicitors";

/**
 * Solicitor chats (ADR-100, migration 20261215030000; Brief v3.0 §6, §9):
 * each party of a project chats one-to-one with that project's appointed
 * Solicitor, after Admin authorisation, never with another project's
 * Solicitor; closed chats stay readable for both sides.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;
const as = (p: Person, role: Role) => ({ ...p, role });

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (!hasDb) return;
  await retirePeople(client);
  await client.end();
});

async function authorise(admin: Person, threadId: string) {
  expect(await decideThreads(as(admin, Role.ADMIN), [threadId], "APPROVE")).toEqual({
    ok: true,
    decided: 1,
  });
}

describe.skipIf(!hasDb)("Solicitor chats (Brief §6)", () => {
  it("lets each party chat with their own project's Solicitor only", async () => {
    const project = await fundedProject(client);
    const solicitor = project.solicitor;
    await subscribe(client, solicitor.profileId, "SOLICITOR");
    const sol = as(solicitor, Role.SOLICITOR);

    // Everyone on the project, with their role.
    const parties = await solicitorChatParties(project.projectId);
    expect(new Map(parties.map((p) => [p.profileId, p.role]))).toEqual(
      new Map([
        [project.landlord.profileId, "LANDLORD"],
        [project.agent.profileId, "AGENT"],
        [project.lead.profileId, "LEAD"],
        [project.co.profileId, "CO_INVESTOR"],
      ]),
    );
    expect(
      await canMessageSolicitor(as(project.lead, Role.INVESTOR), project.projectId),
    ).toBe(true);

    // The Lead asks; the chat waits for PropLink, with the Solicitor as A.
    const asked = await ensureSolicitorThread(
      as(project.lead, Role.INVESTOR),
      project.projectId,
    );
    if (!asked.ok) throw new Error(asked.error);
    const { rows } = await client.query(
      `SELECT "pairType"::text, "participantA", "participantB", status::text
       FROM public.chat_threads WHERE id = $1`,
      [asked.threadId],
    );
    expect(rows[0]).toEqual({
      pairType: "SOLICITOR_PARTY",
      participantA: solicitor.profileId,
      participantB: project.lead.profileId,
      status: "PENDING",
    });
    // Asking again returns the same chat; no group rooms.
    expect(
      await ensureSolicitorThread(as(project.lead, Role.INVESTOR), project.projectId),
    ).toEqual({ ok: true, threadId: asked.threadId });
    await authorise(project.admin, asked.threadId);
    const open = await threadAccess(as(project.lead, Role.INVESTOR), asked.threadId);
    expect(open).toMatchObject({ ok: true, state: "open", canSend: true });

    // The Landlord and the Agent too; the Solicitor names a party.
    expect(
      (
        await ensureSolicitorThread(
          as(project.landlord, Role.LANDLORD),
          project.projectId,
        )
      ).ok,
    ).toBe(true);
    expect(
      (await ensureSolicitorThread(as(project.agent, Role.AGENT), project.projectId)).ok,
    ).toBe(true);
    const toCo = await ensureSolicitorThread(
      sol,
      project.projectId,
      project.co.profileId,
    );
    expect(toCo.ok).toBe(true);

    // Outsiders and other projects' Solicitors are refused, by the service
    // and by the database.
    const outsider = await person(client, "INVESTOR");
    expect(
      await ensureSolicitorThread(as(outsider, Role.INVESTOR), project.projectId),
    ).toMatchObject({ ok: false, status: 404 });
    expect(
      await ensureSolicitorThread(sol, project.projectId, outsider.profileId),
    ).toMatchObject({
      ok: false,
      status: 404,
    });
    const other = await fundedProject(client);
    const otherSol = as(other.solicitor, Role.SOLICITOR);
    expect(
      await ensureSolicitorThread(otherSol, project.projectId, project.lead.profileId),
    ).toMatchObject({ ok: false, status: 404 });
    const insert = (a: string, b: string) =>
      client.query(
        `INSERT INTO public.chat_threads (id, "contextType", "contextId", "pairType", "participantA", "participantB", "updatedAt")
         VALUES ($1, 'PROJECT', $2, 'SOLICITOR_PARTY', $3, $4, now())`,
        [randomUUID(), project.projectId, a, b],
      );
    await expect(insert(other.solicitor.profileId, project.co.profileId)).rejects.toThrow(
      /appointed Solicitor/,
    );
    await expect(insert(solicitor.profileId, outsider.profileId)).rejects.toThrow(
      /party of the same project/,
    );
    await expect(insert(solicitor.profileId, other.solicitor.profileId)).rejects.toThrow(
      /party of the same project/,
    );

    // Once the workspace closes, the chat is a read-only record for both.
    const { rows: appointment } = await client.query(
      `SELECT id FROM public.project_solicitors WHERE "projectId" = $1 AND status = 'ACTIVE'`,
      [project.projectId],
    );
    expect(
      await endSolicitor(
        as(project.admin, Role.ADMIN),
        appointment[0].id,
        "Project finished",
      ),
    ).toEqual({ ok: true });
    for (const viewer of [as(project.lead, Role.INVESTOR), sol]) {
      expect(await threadAccess(viewer, asked.threadId)).toMatchObject({
        ok: true,
        state: "closed",
        canRead: true,
        canSend: false,
      });
    }
    expect(
      (await listThreadsFor(as(project.lead, Role.INVESTOR))).map((t) => t.id),
    ).toContain(asked.threadId);
    expect(
      await canMessageSolicitor(as(project.lead, Role.INVESTOR), project.projectId),
    ).toBe(false);
    expect(
      await ensureSolicitorThread(as(project.landlord, Role.LANDLORD), project.projectId),
    ).toMatchObject({ ok: false, status: 409 });
  }, 180_000);

  it("waits for the Solicitor's appointment", async () => {
    const project = await fundedProject(client);
    const { rows } = await client.query(
      `SELECT id FROM public.project_solicitors WHERE "projectId" = $1`,
      [project.projectId],
    );
    await endSolicitor(as(project.admin, Role.ADMIN), rows[0].id, "Replaced");
    expect(
      await ensureSolicitorThread(as(project.lead, Role.INVESTOR), project.projectId),
    ).toMatchObject({ ok: false, status: 409 });
    const next = await activeSolicitor(client, project.projectId, project.admin);
    expect(
      (
        await ensureSolicitorThread(
          as(next, Role.SOLICITOR),
          project.projectId,
          project.agent.profileId,
        )
      ).ok,
    ).toBe(true);
  }, 180_000);
});
