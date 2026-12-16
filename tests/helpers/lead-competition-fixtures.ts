import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { Role } from "@/generated/prisma/enums";
import { decideNomination, respondToNomination } from "@/services/projects/lead";
import { expressInterest } from "@/services/projects/projects";
import {
  confirmLead,
  decideProof,
  submitLeadProposal,
} from "@/services/projects/leadCompetition";

import { person, subscribe, type Person } from "./project-fixtures";

/**
 * Lead Investor competition fixtures (ADR-097) for database tests. Time is
 * moved forward through the services' `now` argument, never by editing rows.
 * Callers mock rate limits and email, like the other project fixtures.
 */

const as = (p: Person, role: Role) => ({ ...p, role });
const DAY_MS = 86_400_000;

/** A clean uploaded document owned by `ownerId`, as /api/uploads/files leaves it. */
export async function proofFile(client: Client, ownerId: string): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.uploaded_files (id, "ownerId", purpose, status, "originalName", "declaredType",
       "sizeBytes", sha256, "storageKey", "updatedAt")
     VALUES ($1, $2, 'document', 'AVAILABLE', 'bank-letter.pdf', 'application/pdf', 100, repeat('b', 64), $3, now())`,
    [id, ownerId, `files/${id}`],
  );
  return id;
}

/** A KYC-approved Investor with an active Lead Investor subscription. */
export async function eligibleLead(client: Client, name?: string): Promise<Person> {
  const lead = await person(client, "INVESTOR", name ? { name } : {});
  await subscribe(client, lead.profileId, "LEAD_INVESTOR");
  return lead;
}

export const PROPOSAL = (
  proofFileId: string,
  overrides: Record<string, string> = {},
) => ({
  plan: "Strip out, re-roof, rewire and refit the kitchen; sell within nine months.",
  budget: "45000",
  timelineWeeks: "36",
  coInvestorSharePercent: "60",
  proofFileId,
  ...overrides,
});

/**
 * Makes a fresh eligible Lead win the project's competition: proposes,
 * the Admin accepts the proof, the window closes and the Lead confirms.
 * Returns the Lead; the project is then OPEN_FOR_INVESTMENT.
 */
export async function leadByCompetition(
  client: Client,
  projectId: string,
  admin: Person,
  lead?: Person,
): Promise<Person> {
  const winner = lead ?? (await eligibleLead(client));
  const sent = await submitLeadProposal(
    as(winner, Role.INVESTOR),
    projectId,
    PROPOSAL(await proofFile(client, winner.profileId)),
  );
  if (!sent.ok) throw new Error(`proposal: ${sent.error}`);
  const proof = await decideProof(admin, sent.data.proposalId, { approve: true });
  if (!proof.ok) throw new Error(`proof: ${proof.error}`);
  // Past any window the settings allow (at most 14 days).
  const later = new Date(Date.now() + 15 * DAY_MS);
  let confirmed = await confirmLead(as(winner, Role.INVESTOR), projectId, later);
  // Another test file reading open rounds at the real time can make the offer
  // first, so it expires before `later`. That offer is live now: confirm it now.
  if (!confirmed.ok) confirmed = await confirmLead(as(winner, Role.INVESTOR), projectId);
  if (!confirmed.ok) throw new Error(`confirm: ${confirmed.error}`);
  return winner;
}

/**
 * A Lead confirmed under the legacy rule (OD-13): a nomination recorded as
 * if made before ADR-097, accepted and approved through the services. The
 * project then follows the legacy Solicitor path (ADR-086 S3), not ADR-099.
 */
export async function legacyLead(
  client: Client,
  projectId: string,
  chain: { agent: Person; admin: Person },
): Promise<Person> {
  const lead = await person(client, "INVESTOR");
  const interest = await expressInterest(as(lead, Role.INVESTOR), projectId);
  if (!interest.ok) throw new Error(`interest: ${interest.error}`);
  const nominationId = randomUUID();
  await client.query(
    `INSERT INTO public.project_lead_nominations (id, "projectId", "investorId", "nominatedBy", "updatedAt")
     VALUES ($1, $2, $3, $4, now())`,
    [nominationId, projectId, lead.profileId, chain.agent.profileId],
  );
  const accepted = await respondToNomination(as(lead, Role.INVESTOR), nominationId, true);
  if (!accepted.ok) throw new Error(`accept: ${accepted.error}`);
  const approved = await decideNomination(
    as(chain.admin, Role.ADMIN),
    nominationId,
    true,
  );
  if (!approved.ok) throw new Error(`approve: ${approved.error}`);
  return lead;
}
