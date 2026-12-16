import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activeSolicitor,
  mandateChain,
  TERMS,
  type Person,
  retirePeople,
} from "../helpers/project-fixtures";
import { coInvestorsJoin } from "../helpers/co-investor-fixtures";
import { leadByCompetition } from "../helpers/lead-competition-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", () => ({
  sendProjectEmail: vi.fn().mockResolvedValue(undefined),
}));

import { Role } from "@/generated/prisma/enums";
import { MockAiProvider, setAiProviderForTests, type AiProvider } from "@/services/ai";
import {
  agreementDraftsForProject,
  approveAgreementDraft,
  discardAgreementDraft,
  saveAgreementDraft,
  startAgreementDraft,
} from "@/services/agreementDrafts/drafts";
import { PLACEHOLDER_NOTICE } from "@/services/agreementDrafts/templates";
import {
  prepareAgreement,
  reissueAgreement,
  sendAgreement,
  voidAgreement,
} from "@/services/projects/agreements";
import { createPledge } from "@/services/projects/pledges";
import { publishProject } from "@/services/projects/projects";
import { MemoryObjectStore } from "@/services/uploads/objectStore";
import { setUploadBackendsForTests } from "@/services/uploads/pipeline";
import { MockMalwareScanner } from "@/services/uploads/scanner";

/**
 * ADR-106 (migration 20261219000000) on the disposable database: the
 * Solicitor's agreement draft with and without AI, the figure flags, and the
 * exit gate: a drafted agreement cannot reach e-signature without the
 * Solicitor's approval.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  setUploadBackendsForTests(new MemoryObjectStore(), new MockMalwareScanner());
});

afterAll(async () => {
  setAiProviderForTests(undefined);
  if (hasDb) await retirePeople(client);
  setUploadBackendsForTests(null, null);
  if (hasDb) await client.end();
});

const as = (p: Person, role: Role) => ({ ...p, role });
const TERMS_OF = {
  title: "Joint investment agreement",
  lossAllocation: "Losses are shared in proportion to each party's capital contribution.",
};

/** A FUNDED project (£100,000: Lead £60,000 + co £40,000) with a Solicitor. */
async function fundedProject() {
  const chain = await mandateChain(client);
  const published = await publishProject(
    as(chain.agent, Role.AGENT),
    chain.mandateId,
    TERMS,
  );
  if (!published.ok) throw new Error(published.error);
  const projectId = published.data.projectId;
  const lead = await leadByCompetition(client, projectId, chain.admin);
  const pledge = await createPledge(
    as(lead, Role.INVESTOR),
    projectId,
    "60000",
    randomUUID(),
  );
  if (!pledge.ok) throw new Error("lead pledge failed");
  await coInvestorsJoin(client, projectId, [{ amount: "40000", sharePercent: "30" }]);
  const solicitor = as(
    await activeSolicitor(client, projectId, chain.admin),
    Role.SOLICITOR,
  );
  return { ...chain, projectId, solicitor };
}

const own = (text: string) =>
  text
    .replace(`${PLACEHOLDER_NOTICE}\n\n`, "")
    .replace(/\[Set out [^\]]*\]/g, "As agreed between the parties in writing.")
    .replace(/\[MISSING: [^\]]*\]/g, "As recorded by the Solicitor");

describe.skipIf(!hasDb)("agreement drafting for Solicitors (ADR-106)", () => {
  it("drafts with AI, and reaches e-signature only after the Solicitor approves", async () => {
    setAiProviderForTests(new MockAiProvider());
    const project = await fundedProject();
    const { solicitor, projectId } = project;

    // Only the project's Solicitor drafts.
    expect(
      await startAgreementDraft(as(project.agent, Role.AGENT), projectId, {
        kind: "PROJECT",
      }),
    ).toMatchObject({ ok: false, status: 404 });
    const started = await startAgreementDraft(solicitor, projectId, { kind: "PROJECT" });
    if (!started.ok) throw new Error(started.error);
    expect(started.data.aiUsed).toBe(true);
    const { draftId } = started.data;
    // One open draft per kind.
    expect(
      await startAgreementDraft(solicitor, projectId, { kind: "PROJECT" }),
    ).toMatchObject({ ok: false, status: 409 });

    const [draft] = await agreementDraftsForProject(solicitor, projectId);
    expect(draft).toMatchObject({
      id: draftId,
      status: "DRAFT",
      aiUsed: true,
      used: false,
    });
    expect(draft.text).toContain(PLACEHOLDER_NOTICE);
    expect(draft.text).toContain("The pledges above total £100,000");
    expect(draft.text).not.toMatch(/\{\{/);
    expect(draft.flags.filter((flag) => flag.kind === "inconsistent")).toEqual([]);
    expect(draft.problems.length).toBeGreaterThan(0);

    // Not approved: no agreement can be prepared from it, by the service...
    expect(
      await prepareAgreement(solicitor, projectId, { ...TERMS_OF, draftId }),
    ).toMatchObject({ ok: false, status: 409 });
    // ...or by writing the row directly (database guard).
    const { rows: files } = await client.query(
      `SELECT id FROM public.uploaded_files WHERE "ownerId" = $1 LIMIT 1`,
      [solicitor.profileId],
    );
    const anyFile = files[0]?.id ?? randomUUID();
    if (anyFile) {
      await expect(
        client.query(
          `INSERT INTO public.project_agreements
             (id, "projectId", version, title, "draftFileId", "lossAllocation", "createdBy", "draftId", "updatedAt")
           VALUES ($1, $2, 99, 'x', $3, 'x', $4, $5, now())`,
          [randomUUID(), projectId, anyFile, solicitor.profileId, draftId],
        ),
      ).rejects.toThrow(/must approve the draft/);
    }

    // Placeholder wording cannot be approved as it stands.
    expect(await approveAgreementDraft(solicitor, draftId)).toMatchObject({
      ok: false,
      status: 400,
    });
    // The Solicitor makes the wording their own, then approves.
    const edited = own(draft.text);
    expect(await saveAgreementDraft(solicitor, draftId, edited)).toEqual({ ok: true });
    const approved = await approveAgreementDraft(solicitor, draftId);
    if (!approved.ok) throw new Error(approved.error);
    // An approved draft is fixed.
    expect(
      await saveAgreementDraft(solicitor, draftId, `${edited}\nMore.`),
    ).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(await discardAgreementDraft(solicitor, draftId)).toMatchObject({ ok: false });
    await expect(
      client.query(
        `UPDATE public.agreement_drafts SET "text" = 'changed' WHERE id = $1`,
        [draftId],
      ),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      client.query(`DELETE FROM public.agreement_drafts WHERE id = $1`, [draftId]),
    ).rejects.toThrow(/kept/);

    // The draft's document cannot be used while hiding where it came from.
    const hidden = await prepareAgreement(solicitor, projectId, {
      ...TERMS_OF,
      draftFileId: approved.data.fileId,
    });
    expect(hidden.ok).toBe(false);

    const prepared = await prepareAgreement(solicitor, projectId, {
      ...TERMS_OF,
      draftId,
    });
    if (!prepared.ok) throw new Error(prepared.error);
    const { rows } = await client.query(
      `SELECT "draftId", "aiUsed", "draftFileId", kind FROM public.project_agreements WHERE id = $1`,
      [prepared.data.agreementId],
    );
    expect(rows[0]).toEqual({
      draftId,
      aiUsed: true,
      draftFileId: approved.data.fileId,
      kind: "PROJECT",
    });
    // The AI record cannot be rewritten afterwards.
    await expect(
      client.query(
        `UPDATE public.project_agreements SET "aiUsed" = false WHERE id = $1`,
        [prepared.data.agreementId],
      ),
    ).rejects.toThrow(/fixed/);
    expect(await sendAgreement(solicitor, prepared.data.agreementId)).toEqual({
      ok: true,
    });

    // A re-issue keeps the drafting record.
    expect(
      await voidAgreement(
        solicitor,
        prepared.data.agreementId,
        "Re-issuing with a correction",
      ),
    ).toMatchObject({ ok: true });
    const again = await reissueAgreement(
      as(project.admin, Role.ADMIN),
      prepared.data.agreementId,
    );
    if (again.ok) {
      const { rows: reissued } = await client.query(
        `SELECT "draftId", "aiUsed" FROM public.project_agreements WHERE id = $1`,
        [again.data.agreementId],
      );
      expect(reissued[0]).toEqual({ draftId, aiUsed: true });
    }
  });

  it("drafts from the records alone when AI is off, and never trusts AI figures", async () => {
    const project = await fundedProject();
    const { solicitor, projectId } = project;

    setAiProviderForTests(null);
    const plain = await startAgreementDraft(solicitor, projectId, {
      kind: "LANDLORD_AGENT",
    });
    if (!plain.ok) throw new Error(plain.error);
    expect(plain.data.aiUsed).toBe(false);

    // A provider that alters a figure: the amount is flagged for the Solicitor.
    const base = new MockAiProvider();
    const inventing: AiProvider = {
      name: "mock",
      model: "mock",
      maxOutputTokens: 800,
      draftListing: base.draftListing.bind(base),
      async draftAgreement(input) {
        const result = await base.draftAgreement(input);
        return {
          ...result,
          draft: {
            text: `${result.draft.text}\nA deposit of £12,345 is payable.`,
            flags: [{ kind: "check", message: "Check   the completion date." }],
          },
        };
      },
    };
    setAiProviderForTests(inventing);
    const flagged = await startAgreementDraft(solicitor, projectId, {
      kind: "LANDLORD_INVESTOR",
    });
    if (!flagged.ok) throw new Error(flagged.error);
    expect(flagged.data.aiUsed).toBe(true);

    // A provider that drops the parties: its answer is not used at all.
    setAiProviderForTests({
      ...inventing,
      async draftAgreement(input) {
        const result = await base.draftAgreement(input);
        return {
          ...result,
          draft: {
            text: result.draft.text.replace(/\{\{name:[^}]+\}\}/g, "Someone"),
            flags: [],
          },
        };
      },
    });
    const discarded = await startAgreementDraft(solicitor, projectId, {
      kind: "AGENT_INVESTOR",
    });
    if (!discarded.ok) throw new Error(discarded.error);
    expect(discarded.data.aiUsed).toBe(false);

    const drafts = await agreementDraftsForProject(solicitor, projectId);
    const byKind = Object.fromEntries(drafts.map((draft) => [draft.kind, draft]));
    expect(byKind.LANDLORD_INVESTOR.flags).toEqual(
      expect.arrayContaining([
        { kind: "check", message: "Check the completion date.", source: "ai" },
        {
          kind: "inconsistent",
          message: "£12,345 is in the draft but not in the project's records. Check it.",
          source: "text",
        },
      ]),
    );
    expect(byKind.AGENT_INVESTOR.text).not.toContain("Someone");

    // A discarded draft frees the kind for a new one.
    expect(await discardAgreementDraft(solicitor, plain.data.draftId)).toEqual({
      ok: true,
    });
    setAiProviderForTests(null);
    expect(
      await startAgreementDraft(solicitor, projectId, { kind: "LANDLORD_AGENT" }),
    ).toMatchObject({ ok: true });
  });
});
