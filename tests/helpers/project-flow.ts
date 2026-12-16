import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { Role } from "@/generated/prisma/enums";
import { renderPdf } from "@/lib/pdf/simplePdf";
import { getMockESignProvider } from "@/services/esign";
import {
  prepareAgreement,
  processESignWebhook,
  sendAgreement,
} from "@/services/projects/agreements";
import { createPledge } from "@/services/projects/pledges";
import { publishProject } from "@/services/projects/projects";
import { uploadFile } from "@/services/uploads/pipeline";

import {
  activeSolicitor,
  mandateChain,
  person,
  TERMS,
  type Person,
} from "./project-fixtures";
import { coInvestorsJoin } from "./co-investor-fixtures";
import { leadByCompetition, legacyLead } from "./lead-competition-fixtures";

/**
 * Phase 4 flows through the real services, for database tests that need a
 * project further along (callers mock rate limits, email and, for signing,
 * set memory upload backends). Every party is a fresh account.
 */

export const as = (p: Person, role: Role) => ({ ...p, role });

/**
 * Published, Lead confirmed, pledged £60,000 (Lead) + £40,000 (co) = FUNDED.
 * By default the Lead wins the Lead competition and the Co-Investor joins by
 * offer (ADR-103); `lead: "legacy"` uses a nominated Lead, whose projects
 * keep direct pledges.
 */
export async function fundedProject(
  client: Client,
  mode: "REFURBISHMENT" | "DEVELOPMENT_JV" = "REFURBISHMENT",
  options: { lead?: "competition" | "legacy" } = {},
) {
  const chain = await mandateChain(client);
  const published = await publishProject(as(chain.agent, Role.AGENT), chain.mandateId, {
    ...TERMS,
    mode,
  });
  if (!published.ok) throw new Error(published.error);
  const projectId = published.data.projectId;
  const legacy = options.lead === "legacy";
  // ADR-097: the Lead wins the sealed-proposal competition (or legacy nomination).
  const lead = legacy
    ? await legacyLead(client, projectId, chain)
    : await leadByCompetition(client, projectId, chain.admin);
  const p1 = await createPledge(
    as(lead, Role.INVESTOR),
    projectId,
    "60000",
    randomUUID(),
  );
  if (!p1.ok) throw new Error(`lead pledge: ${p1.error}`);
  let co: Person;
  let coPledgeId: string;
  if (legacy) {
    co = await person(client, "INVESTOR");
    const p2 = await createPledge(
      as(co, Role.INVESTOR),
      projectId,
      "40000",
      randomUUID(),
    );
    if (!p2.ok) throw new Error(`co pledge: ${p2.error}`);
    coPledgeId = p2.data.pledgeId;
  } else {
    // ADR-103: the Co-Investor joins by an accepted offer.
    [co] = await coInvestorsJoin(client, projectId, [
      { amount: "40000", sharePercent: "30" },
    ]);
    const { rows } = await client.query(
      `SELECT id FROM public.project_pledges WHERE "projectId" = $1 AND "investorId" = $2`,
      [projectId, co.profileId],
    );
    if (!rows[0]) throw new Error("co offer was not accepted");
    coPledgeId = rows[0].id;
  }
  const solicitor = await activeSolicitor(client, projectId, chain.admin);
  return {
    ...chain,
    projectId,
    lead,
    co,
    solicitor,
    pledgeIds: [p1.data.pledgeId, coPledgeId],
  };
}

/** Prepares, sends and has every party sign (mock provider). Returns the agreement id. */
export async function signAgreement(
  client: Client,
  project: Awaited<ReturnType<typeof fundedProject>>,
  shares?: Record<string, string>,
  /** Extra agreement terms, e.g. the Agent's sales fee (ADR-101). */
  terms: Record<string, unknown> = {},
) {
  const sol = as(project.solicitor, Role.SOLICITOR);
  const draft = await uploadFile(project.solicitor, {
    bytes: renderPdf([{ text: "Project agreement" }], { title: "Agreement" }),
    declaredType: "application/pdf",
    originalName: "agreement.pdf",
    purpose: "document",
  });
  if (!draft.ok) throw new Error(draft.error);
  const prepared = await prepareAgreement(sol, project.projectId, {
    title: "Joint investment agreement",
    draftFileId: draft.fileId,
    lossAllocation:
      "Losses are shared in proportion to each party's capital contribution.",
    ...terms,
  });
  if (!prepared.ok) throw new Error(prepared.error);
  const agreementId = prepared.data.agreementId;
  if (shares) {
    const { setPartyShares } = await import("@/services/projects/agreements");
    const set = await setPartyShares(sol, agreementId, shares);
    if (!set.ok) throw new Error(set.error);
  }
  const sent = await sendAgreement(sol, agreementId);
  if (!sent.ok) throw new Error(sent.error);
  const { rows } = await client.query(
    `SELECT a."envelopeId", p."providerSignerId" FROM public.agreement_parties p
     JOIN public.project_agreements a ON a.id = p."agreementId" WHERE a.id = $1`,
    [agreementId],
  );
  for (const row of rows) {
    const event = getMockESignProvider().signedEvent(
      "SIGNED",
      row.envelopeId,
      row.providerSignerId,
    );
    const result = await processESignWebhook(event.rawBody, event.headers);
    if (!result.ok) throw new Error("signature event refused");
  }
  return agreementId;
}
