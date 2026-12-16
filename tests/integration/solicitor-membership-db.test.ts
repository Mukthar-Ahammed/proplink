import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { person, type Person } from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  consumeRateLimits: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/services/email/mailer", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return Object.fromEntries(
    Object.keys(actual).map((name) => [name, vi.fn().mockResolvedValue(undefined)]),
  );
});

import { Role } from "@/generated/prisma/enums";
import { sendSolicitorApplicationEmail } from "@/services/email/mailer";
import {
  attachDocument,
  decideApplication,
  decideFeeSchedule,
  getMyApplication,
  isApprovedSolicitor,
  publishedFeeSchedule,
  removeDocument,
  saveApplication,
  solicitorPublicCard,
  submitApplication,
  submitFeeSchedule,
} from "@/services/solicitorMembership/membership";
import {
  mySupportMessages,
  sendAdminSupportMessage,
  sendMySupportMessage,
  supportMessagesForAdmin,
  unreadSupportCounts,
} from "@/services/solicitorMembership/supportChat";
import { sendSolicitorSupportReplyEmail } from "@/services/email/mailer";

/**
 * Developer Brief v3.0 §2, §6 (ADR-095; migration
 * 20261214010000_solicitor_membership) against the disposable local Postgres:
 * apply → documents → fee schedule → send → changes → send → approve, with the
 * panel firm created on approval; and the database rules underneath.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (hasDb) await client.end();
});

const solicitorActor = (p: Person) => ({
  profileId: p.profileId,
  legacyUserId: p.legacyUserId,
  role: Role.SOLICITOR,
});
const adminActor = (p: Person) => ({
  profileId: p.profileId,
  legacyUserId: p.legacyUserId,
});

/** A clean uploaded document owned by `ownerId`, as /api/uploads/files leaves it. */
async function cleanFile(ownerId: string, status = "AVAILABLE"): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.uploaded_files (id, "ownerId", purpose, status, "originalName", "declaredType",
       "sizeBytes", sha256, "storageKey", "updatedAt")
     VALUES ($1, $2, 'document', $3::"UploadStatus", 'doc.pdf', 'application/pdf', 100, repeat('a', 64), $4, now())`,
    [id, ownerId, status, status === "AVAILABLE" ? `files/${id}` : `quarantine/${id}`],
  );
  return id;
}

const sraNumber = () => String(Math.floor(100000 + Math.random() * 899999));

const FIRM = (sra: string) => ({
  firmName: "Test & Co Solicitors",
  sraFirmNumber: sra,
  sraSolicitorId: "123456",
  officeAddress: "1 High Street, Leeds",
  regions: ["Yorkshire and the Humber"],
  experienceYears: "12",
  workTypes: ["Joint venture agreements"],
  insurerName: "Example Insurance",
  insuranceCover: "3000000",
  insuranceRenewsOn: "2030-01-31",
});
const FEES = {
  items: [
    { kind: "FEE", label: "Joint venture agreement", amount: "1500" },
    { kind: "DISBURSEMENT", label: "Land Registry fee", amount: "150" },
  ],
};

async function readyApplicant(sra = sraNumber()) {
  const solicitor = await person(client, Role.SOLICITOR);
  const actor = solicitorActor(solicitor);
  expect((await saveApplication(actor, FIRM(sra))).ok).toBe(true);
  for (const kind of ["SRA_AUTHORISATION", "INSURANCE_CERTIFICATE"]) {
    const fileId = await cleanFile(solicitor.profileId);
    expect((await attachDocument(actor, { kind, fileId })).ok).toBe(true);
  }
  expect((await submitFeeSchedule(actor, FEES)).ok).toBe(true);
  return { solicitor, actor, sra };
}

describe.skipIf(!hasDb)("solicitor application (brief §6)", () => {
  it("runs apply → changes → approve, creating the panel firm and publishing the fees", async () => {
    const admin = await person(client, Role.ADMIN);
    const solicitor = await person(client, Role.SOLICITOR);
    const actor = solicitorActor(solicitor);

    // An empty application can't be sent, and says what is missing.
    const empty = await submitApplication(actor);
    expect(empty).toMatchObject({ ok: false, status: 409 });
    expect(empty.ok ? "" : empty.error).toMatch(/SRA firm number.*Fixed fee schedule/);
    expect(await isApprovedSolicitor(solicitor.profileId)).toBe(false);

    const sra = sraNumber();
    expect((await saveApplication(actor, FIRM(sra))).ok).toBe(true);
    // Someone else's file, or one still in quarantine, can't be attached.
    const other = await person(client, Role.SOLICITOR);
    expect(
      (
        await attachDocument(actor, {
          kind: "SRA_AUTHORISATION",
          fileId: await cleanFile(other.profileId),
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await attachDocument(actor, {
          kind: "SRA_AUTHORISATION",
          fileId: await cleanFile(solicitor.profileId, "QUARANTINED"),
        })
      ).ok,
    ).toBe(false);
    const sraFile = await cleanFile(solicitor.profileId);
    const attached = await attachDocument(actor, {
      kind: "SRA_AUTHORISATION",
      fileId: sraFile,
    });
    expect(attached.ok).toBe(true);
    // The same file can't be attached twice.
    expect((await attachDocument(actor, { kind: "OTHER", fileId: sraFile })).ok).toBe(
      false,
    );
    expect((await submitFeeSchedule(actor, FEES)).ok).toBe(true);
    expect((await getMyApplication(actor))?.missing).toEqual([
      "Professional indemnity insurance certificate",
    ]);
    await attachDocument(actor, {
      kind: "INSURANCE_CERTIFICATE",
      fileId: await cleanFile(solicitor.profileId),
    });
    expect((await submitApplication(actor)).ok).toBe(true);
    expect(sendSolicitorApplicationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "received" }),
    );

    // While it is reviewed nothing can change.
    expect(await saveApplication(actor, FIRM(sra))).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(
      await removeDocument(actor, attached.ok ? attached.data.documentId : ""),
    ).toMatchObject({ status: 409 });

    const app = (await getMyApplication(actor))!.application;
    // Asking for changes needs a note.
    expect(
      await decideApplication(adminActor(admin), app.id, "changes", {}),
    ).toMatchObject({
      ok: false,
    });
    expect(
      (
        await decideApplication(adminActor(admin), app.id, "changes", {
          note: "Add your SRA ID",
        })
      ).ok,
    ).toBe(true);
    expect((await getMyApplication(actor))?.editable).toBe(true);
    // A second fee version before approval: the newest is reviewed.
    expect(
      (
        await submitFeeSchedule(actor, {
          items: [{ kind: "FEE", label: "JV agreement", amount: "1400" }],
        })
      ).ok,
    ).toBe(true);
    expect((await submitApplication(actor)).ok).toBe(true);
    expect((await decideApplication(adminActor(admin), app.id, "approve", {})).ok).toBe(
      true,
    );
    expect(await isApprovedSolicitor(solicitor.profileId)).toBe(true);

    const firm = await client.query<{ name: string; status: string }>(
      `SELECT f.name, f.status::text FROM public.solicitor_firms f
       JOIN public.solicitor_applications a ON a."firmId" = f.id WHERE a.id = $1`,
      [app.id],
    );
    expect(firm.rows[0]).toEqual({ name: "Test & Co Solicitors", status: "APPROVED" });
    const published = await publishedFeeSchedule(solicitor.profileId);
    expect(published?.version).toBe(2);
    expect(published?.items.map((i) => i.amountGBP)).toEqual([BigInt(140000)]);
    const versions = await client.query<{ version: number; status: string }>(
      `SELECT version, status::text FROM public.solicitor_fee_schedules WHERE "profileId" = $1 ORDER BY version`,
      [solicitor.profileId],
    );
    expect(versions.rows).toEqual([
      { version: 1, status: "REJECTED" },
      { version: 2, status: "APPROVED" },
    ]);

    // After approval a fee change waits for the Admin; the old version stays published.
    expect(
      (
        await submitFeeSchedule(actor, {
          items: [{ kind: "FEE", label: "JV agreement", amount: "1600" }],
        })
      ).ok,
    ).toBe(true);
    expect(await submitFeeSchedule(actor, FEES)).toMatchObject({ status: 409 });
    expect((await publishedFeeSchedule(solicitor.profileId))?.version).toBe(2);
    const v3 = await client.query<{ id: string }>(
      `SELECT id FROM public.solicitor_fee_schedules WHERE "profileId" = $1 AND version = 3`,
      [solicitor.profileId],
    );
    expect((await decideFeeSchedule(adminActor(admin), v3.rows[0].id, true, {})).ok).toBe(
      true,
    );
    expect((await publishedFeeSchedule(solicitor.profileId))?.version).toBe(3);
  });

  it("reuses an approved panel firm with the same SRA number, and refuses a suspended one", async () => {
    const admin = await person(client, Role.ADMIN);
    const first = await readyApplicant();
    await submitApplication(first.actor);
    const firstApp = (await getMyApplication(first.actor))!.application;
    await decideApplication(adminActor(admin), firstApp.id, "approve", {});

    const colleague = await readyApplicant(first.sra);
    await submitApplication(colleague.actor);
    const colleagueApp = (await getMyApplication(colleague.actor))!.application;
    expect(
      (await decideApplication(adminActor(admin), colleagueApp.id, "approve", {})).ok,
    ).toBe(true);
    const firms = await client.query<{ firmId: string }>(
      `SELECT "firmId" FROM public.solicitor_applications WHERE id IN ($1, $2)`,
      [firstApp.id, colleagueApp.id],
    );
    expect(new Set(firms.rows.map((r) => r.firmId)).size).toBe(1);

    await client.query(
      `UPDATE public.solicitor_firms SET status = 'SUSPENDED', "statusReason" = 'Test',
         "statusChangedAt" = now(), "statusChangedBy" = $2 WHERE id = $1`,
      [firms.rows[0].firmId, admin.profileId],
    );
    const third = await readyApplicant(first.sra);
    await submitApplication(third.actor);
    const thirdApp = (await getMyApplication(third.actor))!.application;
    expect(
      await decideApplication(adminActor(admin), thirdApp.id, "approve", {}),
    ).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  it("enforces the rules in the database", async () => {
    const { solicitor, actor } = await readyApplicant();
    await submitApplication(actor);
    const app = (await getMyApplication(actor))!.application;

    // Only an Admin can decide.
    await expect(
      client.query(
        `UPDATE public.solicitor_applications SET status = 'APPROVED', "decidedAt" = now(),
           "decidedBy" = $2, "firmId" = NULL WHERE id = $1`,
        [app.id, solicitor.profileId],
      ),
    ).rejects.toThrow(/Only an Admin|solicitor_applications_decision/);
    // A submitted fee schedule's lines never change, and schedules are never deleted.
    await expect(
      client.query(
        `UPDATE public.solicitor_fee_schedule_items SET "amountGBP" = 1
         WHERE "scheduleId" IN (SELECT id FROM public.solicitor_fee_schedules WHERE "profileId" = $1)`,
        [solicitor.profileId],
      ),
    ).rejects.toThrow(/not allowed/);
    await expect(
      client.query(`DELETE FROM public.solicitor_fee_schedules WHERE "profileId" = $1`, [
        solicitor.profileId,
      ]),
    ).rejects.toThrow(/not allowed/);
    // A document must be the applicant's own upload.
    const stranger = await person(client, Role.BUYER);
    await expect(
      client.query(
        `INSERT INTO public.solicitor_application_documents (id, "applicationId", "fileId", kind, "uploadedBy")
         VALUES ($1, $2, $3, 'OTHER', $4)`,
        [randomUUID(), app.id, await cleanFile(stranger.profileId), stranger.profileId],
      ),
    ).rejects.toThrow(/applicant's own upload/);
    // Applications are never deleted.
    await expect(
      client.query(`DELETE FROM public.solicitor_applications WHERE id = $1`, [app.id]),
    ).rejects.toThrow(/not allowed/);
  });

  it("only lets a Solicitor account apply", async () => {
    const buyer = await person(client, Role.BUYER);
    expect(
      await saveApplication(
        {
          profileId: buyer.profileId,
          legacyUserId: buyer.legacyUserId,
          role: Role.BUYER,
        },
        FIRM(sraNumber()),
      ),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it("gives the applicant a support chat with PropLink, without a subscription", async () => {
    const admin = await person(client, Role.ADMIN);
    const solicitor = await person(client, Role.SOLICITOR);
    const other = await person(client, Role.SOLICITOR);
    const me = solicitorActor(solicitor);
    // Before an application exists there is nowhere to write.
    expect(await sendMySupportMessage(me, "Hello")).toMatchObject({
      ok: false,
      status: 404,
    });
    await getMyApplication(me);
    const app = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.solicitor_applications WHERE "profileId" = $1`,
        [solicitor.profileId],
      )
    ).rows[0];

    expect(await sendMySupportMessage(me, "   ")).toMatchObject({ ok: false });
    expect(await sendMySupportMessage(me, "x".repeat(4001))).toMatchObject({ ok: false });
    expect(
      await sendMySupportMessage(me, "  Which insurance cover do you need?\u0007 "),
    ).toEqual({ ok: true });
    expect((await unreadSupportCounts()).get(app.id)).toBe(1);

    // The Admin reads (marks read) and replies; the applicant is told by email.
    const seen = await supportMessagesForAdmin(app.id);
    expect(seen.map((m) => m.body)).toEqual(["Which insurance cover do you need?"]);
    expect((await unreadSupportCounts()).get(app.id)).toBeUndefined();
    expect(
      await sendAdminSupportMessage(adminActor(admin), app.id, "At least £2m."),
    ).toEqual({ ok: true });
    expect(sendSolicitorSupportReplyEmail).toHaveBeenCalled();

    const mine = await mySupportMessages(me);
    expect(mine.map((m) => [m.fromAdmin, m.body])).toEqual([
      [false, "Which insurance cover do you need?"],
      [true, "At least £2m."],
    ]);
    expect(mine[1].readAt).not.toBeNull();
    // Another applicant sees nothing of it.
    await getMyApplication(solicitorActor(other));
    expect(await mySupportMessages(solicitorActor(other))).toEqual([]);

    // Database rules: only the applicant or an active Admin writes; never edited or deleted.
    const insert = (author: string, fromAdmin: boolean) =>
      client.query(
        `INSERT INTO public.solicitor_support_messages (id, "applicationId", "authorId", "fromAdmin", body)
         VALUES ($1, $2, $3, $4, 'hi')`,
        [randomUUID(), app.id, author, fromAdmin],
      );
    await expect(insert(other.profileId, false)).rejects.toThrow(/Only the applicant/);
    await expect(insert(solicitor.profileId, true)).rejects.toThrow(/Only an Admin/);
    await expect(
      client.query(
        `UPDATE public.solicitor_support_messages SET body = 'edited' WHERE "applicationId" = $1`,
        [app.id],
      ),
    ).rejects.toThrow(/never edited/);
    await expect(
      client.query(
        `DELETE FROM public.solicitor_support_messages WHERE "applicationId" = $1`,
        [app.id],
      ),
    ).rejects.toThrow(/not allowed/);
  });

  it("shows an approved Solicitor's firm and published fees on the profile, nothing private", async () => {
    const admin = await person(client, Role.ADMIN);
    const { solicitor, actor, sra } = await readyApplicant();
    expect((await submitApplication(actor)).ok).toBe(true);
    // Nothing is shown until PropLink approves.
    expect(await solicitorPublicCard(solicitor.profileId)).toBeNull();
    const app = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.solicitor_applications WHERE "profileId" = $1`,
        [solicitor.profileId],
      )
    ).rows[0];
    expect((await decideApplication(adminActor(admin), app.id, "approve", {})).ok).toBe(
      true,
    );
    const card = await solicitorPublicCard(solicitor.profileId);
    expect(card).toMatchObject({
      firmName: "Test & Co Solicitors",
      sraFirmNumber: sra,
      insuranceInDate: true,
      fees: {
        version: 1,
        items: [
          { kind: "FEE", label: "Joint venture agreement", amountGBP: BigInt(150000) },
          { kind: "DISBURSEMENT", label: "Land Registry fee", amountGBP: BigInt(15000) },
        ],
      },
    });
    // Never the personal SRA number, the office address or the insurance figures.
    expect(Object.keys(card ?? {}).sort()).toEqual([
      "experienceYears",
      "fees",
      "firmName",
      "insuranceInDate",
      "regions",
      "sraFirmNumber",
      "workTypes",
    ]);
  });
});
