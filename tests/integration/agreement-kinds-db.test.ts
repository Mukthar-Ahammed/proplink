import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { as, fundedProject } from "../helpers/project-flow";
import { retirePeople } from "../helpers/project-fixtures";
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
import { renderPdf } from "@/lib/pdf/simplePdf";
import {
  listAgreements,
  prepareAgreement,
  sendAgreement,
  setPartyShares,
} from "@/services/projects/agreements";
import { uploadFile } from "@/services/uploads/pipeline";

/**
 * Agreement kinds and the Agent's sales fee (ADR-101, migration
 * 20261215040000; Brief §4 step 10, §8): the project agreement plus the four
 * pair agreements, one of each out at a time; the sales fee fixed in the
 * project agreement and frozen once sent.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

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

type Project = Awaited<ReturnType<typeof fundedProject>>;

async function draft(project: Project, terms: Record<string, unknown>) {
  const file = await uploadFile(project.solicitor, {
    bytes: renderPdf([{ text: "Agreement" }], { title: "Agreement" }),
    declaredType: "application/pdf",
    originalName: "agreement.pdf",
    purpose: "document",
  });
  if (!file.ok) throw new Error(file.error);
  return prepareAgreement(as(project.solicitor, Role.SOLICITOR), project.projectId, {
    title: "Agreement between the parties",
    draftFileId: file.fileId,
    lossAllocation:
      "Losses are shared in proportion to each party's capital contribution.",
    ...terms,
  });
}

async function partiesOf(agreementId: string) {
  const { rows } = await client.query(
    `SELECT "profileId", "partyRole"::text AS role, "sharePpm"::text AS share
     FROM public.agreement_parties WHERE "agreementId" = $1 ORDER BY "createdAt"`,
    [agreementId],
  );
  return rows;
}

describe.skipIf(!hasDb)("agreement kinds (Brief §4 step 10)", () => {
  it("names exactly the pair for each kind, with no profit shares", async () => {
    const p = await fundedProject(client);
    const sol = as(p.solicitor, Role.SOLICITOR);

    const la = await draft(p, { kind: "LANDLORD_AGENT" });
    if (!la.ok) throw new Error(la.error);
    expect(await partiesOf(la.data.agreementId)).toEqual([
      { profileId: p.agent.profileId, role: "AGENT", share: "0" },
      { profileId: p.landlord.profileId, role: "LANDLORD", share: "0" },
    ]);
    // One of each kind out at a time; other kinds alongside.
    expect(await draft(p, { kind: "LANDLORD_AGENT" })).toMatchObject({
      ok: false,
      status: 409,
    });
    const ic = await draft(p, { kind: "INVESTOR_CO_INVESTOR" });
    if (!ic.ok) throw new Error(ic.error);
    expect((await partiesOf(ic.data.agreementId)).map((row) => row.role)).toEqual([
      "INVESTOR",
      "INVESTOR",
    ]);
    const li = await draft(p, { kind: "LANDLORD_INVESTOR" });
    const ai = await draft(p, { kind: "AGENT_INVESTOR" });
    expect(li.ok && ai.ok).toBe(true);
    if (!li.ok || !ai.ok) return;
    expect((await partiesOf(li.data.agreementId)).map((row) => row.role).sort()).toEqual([
      "INVESTOR",
      "INVESTOR",
      "LANDLORD",
    ]);
    expect((await partiesOf(ai.data.agreementId)).map((row) => row.role).sort()).toEqual([
      "AGENT",
      "INVESTOR",
      "INVESTOR",
    ]);
    // Shares and the sales fee belong in the project agreement.
    expect(
      await setPartyShares(sol, ic.data.agreementId, { [p.lead.profileId]: "100" }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(
      await draft(p, { kind: "AGENT_INVESTOR", agentFeePercent: "1.5" }),
    ).toMatchObject({
      ok: false,
    });

    // A pair agreement goes out for signature with zero shares.
    expect(await sendAgreement(sol, la.data.agreementId)).toEqual({ ok: true });
    // The database refuses a pair agreement whose parties do not match
    // (an Agent slipped into the Landlord and investors agreement).
    await client.query(
      `INSERT INTO public.agreement_parties (id, "agreementId", "profileId", "partyRole", "sharePpm")
       VALUES (gen_random_uuid(), $1, $2, 'AGENT', 0)`,
      [li.data.agreementId, p.agent.profileId],
    );
    expect(await sendAgreement(sol, li.data.agreementId)).toMatchObject({ ok: false });
    const { rows: still } = await client.query(
      `SELECT status::text FROM public.project_agreements WHERE id = $1`,
      [li.data.agreementId],
    );
    expect(still[0].status).toBe("DRAFT");

    // Every party sees the kind in their list.
    const view = await listAgreements(as(p.agent, Role.AGENT), p.projectId);
    expect(new Set(view?.map((a) => a.kind))).toEqual(
      new Set([
        "LANDLORD_AGENT",
        "INVESTOR_CO_INVESTOR",
        "LANDLORD_INVESTOR",
        "AGENT_INVESTOR",
      ]),
    );
  }, 180_000);

  it("fixes the Agent's sales fee in the project agreement (Brief §8)", async () => {
    const p = await fundedProject(client);
    const sol = as(p.solicitor, Role.SOLICITOR);
    // Default: the mandate's fee (1.25% in the fixtures).
    const byMandate = await draft(p, {});
    if (!byMandate.ok) throw new Error(byMandate.error);
    let view = await listAgreements(sol, p.projectId);
    expect(view?.[0]).toMatchObject({
      kind: "PROJECT",
      agentSalesFee: { basisPoints: 125, fixedGBP: null },
    });
    // The Solicitor writes the agreed figure instead; never both.
    await client.query(
      `UPDATE public.project_agreements
       SET status = 'VOIDED', "endedReason" = 'Redrafted', "completedAt" = now() WHERE id = $1`,
      [byMandate.data.agreementId],
    );
    expect(
      await draft(p, { agentFeePercent: "1.5", agentFeeFixed: "3000" }),
    ).toMatchObject({
      ok: false,
    });
    const agreed = await draft(p, { agentFeePercent: "1.5" });
    if (!agreed.ok) throw new Error(agreed.error);
    view = await listAgreements(sol, p.projectId);
    expect(view?.find((a) => a.id === agreed.data.agreementId)?.agentSalesFee).toEqual({
      basisPoints: 150,
      fixedGBP: null,
    });
    // Frozen once sent.
    expect(await sendAgreement(sol, agreed.data.agreementId)).toEqual({ ok: true });
    await expect(
      client.query(
        `UPDATE public.project_agreements SET "agentSalesFeeBasisPoints" = 100 WHERE id = $1`,
        [agreed.data.agreementId],
      ),
    ).rejects.toThrow(/fixed once the agreement is sent/);
    await expect(
      client.query(
        `UPDATE public.project_agreements SET kind = 'AGENT_INVESTOR' WHERE id = $1`,
        [agreed.data.agreementId],
      ),
    ).rejects.toThrow();
  }, 180_000);
});
