import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { getServerEnv, isPlatformFeeEnabled } from "@/env";
import {
  AgreementDraftStatus,
  AgreementKind,
  PledgeState,
  Role,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { renderPdf } from "@/lib/pdf/simplePdf";
import { writeAudit } from "@/services/admin/audit";
import {
  AGREEMENT_DRAFT_LIMITS,
  AGREEMENT_DRAFT_MAX_OUTPUT_TOKENS,
  AiUnavailableError,
  getAiProvider,
} from "@/services/ai";
import { reserveAiBudget, settleAiBudget } from "@/services/ai/budget";
import {
  approvalProblems,
  checkFacts,
  factValues,
  fillNames,
  fillTemplate,
  PLACEHOLDER_NOTICE,
  TEMPLATE_VERSION,
  templateFor,
  unknownAmounts,
  type DraftFacts,
  type DraftFlag,
  type DraftKind,
} from "@/services/agreementDrafts/templates";
import { bad, type Actor, type ServiceResult } from "@/services/projects/common";
import { PLATFORM_FEE_BASIS_POINTS } from "@/services/projects/platformFee";
import { isProjectSolicitor } from "@/services/projects/solicitorAccess";
import { uploadFile } from "@/services/uploads/pipeline";

/**
 * Agreement drafting for the project's Solicitor (ADR-106; Brief v3.0 §9).
 *
 * A draft starts from a template. Figures come from the project's records;
 * the AI provider, when there is one, does the filling and adds notes on
 * what looks missing or inconsistent. The provider is never given names, and
 * any amount in its answer that the records do not hold is flagged. The
 * Solicitor edits the text and approves it; approval turns the text into the
 * PDF that the agreement is prepared from. The database refuses an agreement
 * made from a draft that is not approved (migration 20261219000000).
 */

export const FEATURE = "agreement_drafting";
const MAX_TEXT = 60000;

const ok = <T>(data: T) => ({ ok: true as const, data });
const uuid = z.uuid();

async function gatherFacts(
  projectId: string,
  kind: DraftKind,
): Promise<{
  facts: DraftFacts;
  names: Record<string, string | null>;
  title: string;
} | null> {
  const project = await db.investorProject.findUnique({
    where: { id: projectId },
    select: {
      title: true,
      mode: true,
      purchaseGBP: true,
      marketValueGBP: true,
      capitalRequiredGBP: true,
      minimumPledgeGBP: true,
      expectedMonths: true,
      leadInvestorId: true,
      agent: { select: { name: true } },
      mandate: { select: { feeType: true, feeBasisPoints: true, feeGBP: true } },
      listing: {
        select: {
          addressLine1: true,
          postcode: true,
          owner: { select: { name: true } },
        },
      },
      pledges: {
        where: { status: { in: [PledgeState.PLEDGED, PledgeState.BINDING] } },
        orderBy: { createdAt: "asc" },
        select: {
          investorId: true,
          amountGBP: true,
          investor: { select: { name: true } },
        },
      },
    },
  });
  if (!project) return null;
  const names: Record<string, string | null> = {
    AGENT: project.agent.name,
    LANDLORD: project.listing.owner.name,
  };
  const pledges = project.pledges.map((pledge, index) => {
    const party = `INVESTOR_${index + 1}`;
    names[party] = pledge.investor.name;
    return {
      party,
      pence: pledge.amountGBP,
      lead: pledge.investorId === project.leadInvestorId,
    };
  });
  const { mandate } = project;
  const agentFee =
    mandate.feeType === "PERCENT"
      ? mandate.feeBasisPoints
        ? { percentBasisPoints: mandate.feeBasisPoints }
        : null
      : mandate.feeGBP
        ? { fixedPence: mandate.feeGBP }
        : null;
  const address = [project.listing.addressLine1, project.listing.postcode]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
  return {
    title: project.title,
    names,
    facts: {
      projectTitle: project.title,
      mode: project.mode,
      propertyAddress: address || null,
      purchasePence: project.purchaseGBP,
      marketValuePence: project.marketValueGBP,
      capitalRequiredPence: project.capitalRequiredGBP,
      minimumPledgePence: project.minimumPledgeGBP,
      expectedMonths: project.expectedMonths,
      agentFee,
      platformFeeBasisPoints:
        kind === "PROJECT" && isPlatformFeeEnabled() ? PLATFORM_FEE_BASIS_POINTS : null,
      pledges,
      hasLead: project.leadInvestorId !== null,
    },
  };
}

/** The template for this project: lines for things that do not apply go. */
function templateBody(kind: DraftKind, facts: DraftFacts) {
  const template = templateFor(kind);
  const body =
    facts.platformFeeBasisPoints === null
      ? template.body
          .split("\n")
          .filter((line) => !line.includes("{{platformFee}}"))
          .join("\n")
      : template.body;
  return { ...template, body };
}

const nameTokens = (text: string) =>
  (text.match(/\{\{name:[A-Za-z0-9_-]+\}\}/g) ?? []).sort();

/** Asks the provider to fill the template; null when it cannot be used. */
async function aiFill(
  solicitor: Actor,
  template: { title: string; body: string },
  facts: DraftFacts,
): Promise<{ text: string; flags: DraftFlag[]; model: string } | null> {
  let provider;
  try {
    provider = getAiProvider();
  } catch {
    return null;
  }
  if (!provider?.draftAgreement) return null;
  const env = getServerEnv();
  const reservation = await reserveAiBudget(
    {
      profileId: solicitor.profileId,
      feature: FEATURE,
      provider: provider.name,
      model: provider.model,
      reservedTokens:
        Math.ceil(template.body.length / 3) + 1200 + AGREEMENT_DRAFT_MAX_OUTPUT_TOKENS,
    },
    {
      perUserDaily: env.AI_DAILY_TOKEN_BUDGET_PER_USER,
      globalDaily: env.AI_GLOBAL_DAILY_BUDGET,
    },
  );
  if (!reservation.ok) {
    console.info(
      JSON.stringify({ event: "agreement_draft.budget", scope: reservation.scope }),
    );
    return null;
  }
  try {
    const result = await provider.draftAgreement({
      templateTitle: template.title,
      template: template.body,
      values: factValues(facts),
    });
    await settleAiBudget(reservation.id, {
      status: "COMPLETED",
      usage: result.usage,
      model: result.model,
    });
    const text = result.draft.text.replace(/\r\n?/g, "\n").trim();
    // The answer must still be this template: same notice, same parties
    // (the pledge lines bring the investors' tokens in when filled).
    const expected = nameTokens(fillTemplate(template.body, facts));
    const intact =
      text.length > 0 &&
      text.length <= AGREEMENT_DRAFT_LIMITS.text &&
      text.includes(PLACEHOLDER_NOTICE) &&
      nameTokens(text).join() === expected.join();
    if (!intact) {
      console.info(JSON.stringify({ event: "agreement_draft.ai_discarded" }));
      return null;
    }
    const flags = result.draft.flags
      .slice(0, AGREEMENT_DRAFT_LIMITS.flags)
      .map((flag): DraftFlag => ({
        kind: flag.kind,
        message: flag.message
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, AGREEMENT_DRAFT_LIMITS.flag),
        source: "ai",
      }));
    return { text, flags: flags.filter((flag) => flag.message), model: result.model };
  } catch (error) {
    const usage = error instanceof AiUnavailableError ? error.usage : undefined;
    await settleAiBudget(reservation.id, { status: "FAILED", usage });
    console.info(
      JSON.stringify({
        event: "agreement_draft.unavailable",
        reason: error instanceof AiUnavailableError ? error.reason : "error",
      }),
    );
    return null;
  }
}

const startSchema = z.object({ kind: z.enum(AgreementKind) });

/** Starts a draft of one kind of agreement for the project. */
export async function startAgreementDraft(
  solicitor: Actor,
  projectId: string,
  raw: unknown,
): Promise<ServiceResult<{ draftId: string; aiUsed: boolean }>> {
  if (
    solicitor.role !== Role.SOLICITOR ||
    !(await isProjectSolicitor(solicitor, projectId))
  )
    return bad("Project not found", 404);
  const parsed = startSchema.safeParse(raw);
  if (!parsed.success) return bad("Choose the kind of agreement");
  const kind = parsed.data.kind as DraftKind;
  const open = await db.agreementDraft.findFirst({
    where: { projectId, kind, status: AgreementDraftStatus.DRAFT },
    select: { id: true },
  });
  if (open) return bad("Finish or discard the current draft of this kind first", 409);
  const gathered = await gatherFacts(projectId, kind);
  if (!gathered) return bad("Project not found", 404);
  const { facts, names } = gathered;
  const template = templateBody(kind, facts);

  const ai = await aiFill(solicitor, template, facts);
  const filled = ai?.text ?? fillTemplate(template.body, facts);
  const flags: DraftFlag[] = [...checkFacts(facts, kind), ...(ai?.flags ?? [])];
  for (const amount of unknownAmounts(filled, facts)) {
    flags.push({
      kind: "inconsistent",
      message: `${amount} is in the draft but not in the project's records. Check it.`,
      source: "text",
    });
  }
  const text = fillNames(filled, names);
  for (const [party, name] of Object.entries(names)) {
    if (!name?.trim() && template.body.includes(`{{name:${party}}}`)) {
      flags.push({
        kind: "missing",
        message: `A party's name is not on record (${party.toLowerCase().replace(/_/g, " ")}).`,
        source: "records",
      });
    }
  }
  const draftId = randomUUID();
  await db.agreementDraft.create({
    data: {
      id: draftId,
      projectId,
      solicitorId: solicitor.profileId,
      kind,
      templateKey: template.key,
      templateVersion: TEMPLATE_VERSION,
      aiUsed: ai !== null,
      aiModel: ai?.model ?? null,
      generatedText: text,
      text,
      flags: flags as unknown as object[],
    },
  });
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "AGREEMENT_DRAFT_STARTED",
    entity: "AgreementDraft",
    entityId: draftId,
    meta: { projectId, kind, aiUsed: ai !== null, flags: flags.length },
  });
  return ok({ draftId, aiUsed: ai !== null });
}

async function ownDraft(solicitor: Actor, draftId: string) {
  if (solicitor.role !== Role.SOLICITOR || !uuid.safeParse(draftId).success) return null;
  const draft = await db.agreementDraft.findUnique({
    where: { id: draftId },
    select: {
      id: true,
      projectId: true,
      kind: true,
      status: true,
      text: true,
      aiUsed: true,
      project: { select: { title: true } },
    },
  });
  if (!draft || !(await isProjectSolicitor(solicitor, draft.projectId))) return null;
  return draft;
}

const textSchema = z
  .string()
  .transform((value) => value.replace(/\r\n?/g, "\n").trim())
  .pipe(z.string().min(1, "The draft is empty").max(MAX_TEXT, "The draft is too long"));

/** The Solicitor's edits. Only a draft that is still a draft can change. */
export async function saveAgreementDraft(
  solicitor: Actor,
  draftId: string,
  rawText: unknown,
): Promise<ServiceResult> {
  const draft = await ownDraft(solicitor, draftId);
  if (!draft) return bad("Draft not found", 404);
  const text = textSchema.safeParse(rawText);
  if (!text.success) return bad(text.error.issues[0]?.message ?? "Check the draft");
  const saved = await db.agreementDraft.updateMany({
    where: { id: draft.id, status: AgreementDraftStatus.DRAFT },
    data: { text: text.data },
  });
  if (saved.count !== 1) return bad("This draft can no longer be changed", 409);
  return { ok: true };
}

/**
 * The Solicitor approves their edited text. The text becomes a PDF through
 * the normal upload pipeline (scanned, private), and only then is the draft
 * approved.
 */
export async function approveAgreementDraft(
  solicitor: Actor,
  draftId: string,
  rawText?: unknown,
): Promise<ServiceResult<{ fileId: string }>> {
  if (rawText !== undefined) {
    const saved = await saveAgreementDraft(solicitor, draftId, rawText);
    if (!saved.ok) return saved;
  }
  const draft = await ownDraft(solicitor, draftId);
  if (!draft) return bad("Draft not found", 404);
  if (draft.status !== AgreementDraftStatus.DRAFT)
    return bad("This draft can no longer be changed", 409);
  const problems = approvalProblems(draft.text);
  if (problems.length > 0) return bad(problems.join(" "));
  const title = `${templateFor(draft.kind as DraftKind).title}: ${draft.project.title}`;
  const uploaded = await uploadFile(solicitor, {
    bytes: renderPdf(
      draft.text
        .replace(/[“”]/g, '"')
        .split("\n")
        .map((text) => ({ text })),
      { title },
    ),
    declaredType: "application/pdf",
    originalName: `agreement-draft-${draft.id.slice(0, 8)}.pdf`,
    purpose: "document",
  });
  if (!uploaded.ok) return bad(uploaded.error, uploaded.status);
  const approved = await db.agreementDraft.updateMany({
    where: { id: draft.id, status: AgreementDraftStatus.DRAFT, text: draft.text },
    data: {
      status: AgreementDraftStatus.APPROVED,
      approvedAt: new Date(),
      fileId: uploaded.fileId,
    },
  });
  if (approved.count !== 1)
    return bad("The draft changed; check it and approve again", 409);
  await writeAudit({
    actorUserId: solicitor.legacyUserId,
    action: "AGREEMENT_DRAFT_APPROVED",
    entity: "AgreementDraft",
    entityId: draft.id,
    meta: { projectId: draft.projectId, kind: draft.kind, aiUsed: draft.aiUsed },
  });
  return ok({ fileId: uploaded.fileId });
}

export async function discardAgreementDraft(
  solicitor: Actor,
  draftId: string,
): Promise<ServiceResult> {
  const draft = await ownDraft(solicitor, draftId);
  if (!draft) return bad("Draft not found", 404);
  const gone = await db.agreementDraft.updateMany({
    where: { id: draft.id, status: AgreementDraftStatus.DRAFT },
    data: { status: AgreementDraftStatus.DISCARDED },
  });
  if (gone.count !== 1) return bad("This draft can no longer be changed", 409);
  return { ok: true };
}

export type AgreementDraftView = {
  id: string;
  kind: AgreementKind;
  status: AgreementDraftStatus;
  aiUsed: boolean;
  text: string;
  flags: DraftFlag[];
  problems: string[];
  used: boolean;
  createdAt: Date;
};

/** The Solicitor's open and approved drafts for a project. */
export async function agreementDraftsForProject(
  solicitor: Actor,
  projectId: string,
): Promise<AgreementDraftView[]> {
  if (!(await isProjectSolicitor(solicitor, projectId))) return [];
  const rows = await db.agreementDraft.findMany({
    where: {
      projectId,
      status: { in: [AgreementDraftStatus.DRAFT, AgreementDraftStatus.APPROVED] },
    },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      kind: true,
      status: true,
      aiUsed: true,
      text: true,
      flags: true,
      createdAt: true,
      _count: { select: { agreements: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    aiUsed: row.aiUsed,
    text: row.text,
    flags: Array.isArray(row.flags) ? (row.flags as unknown as DraftFlag[]) : [],
    problems: row.status === AgreementDraftStatus.DRAFT ? approvalProblems(row.text) : [],
    used: row._count.agreements > 0,
    createdAt: row.createdAt,
  }));
}

/** For prepareAgreement: the approved draft's file and AI record, or null. */
export async function approvedDraftFor(projectId: string, draftId: string) {
  if (!uuid.safeParse(draftId).success) return null;
  const draft = await db.agreementDraft.findFirst({
    where: { id: draftId, projectId, status: AgreementDraftStatus.APPROVED },
    select: { id: true, kind: true, fileId: true, aiUsed: true },
  });
  return draft?.fileId ? { ...draft, fileId: draft.fileId } : null;
}
