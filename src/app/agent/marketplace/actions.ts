"use server";

import { revalidatePath } from "next/cache";

import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  answerQuestion,
  submitProposal,
  withdrawProposal,
  type AgentActor,
} from "@/services/landlord/marketplace";
import {
  cancelVisitAsAgent,
  markVisitDone,
  requestVisit,
} from "@/services/landlord/siteVisits";

export type ProposalState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function agentActor(): Promise<AgentActor | null> {
  const authz = await requireRole(Role.AGENT);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

/** Send or update the Agent's structured proposal (Phase 2 Task 5). */
export async function submitProposalAction(
  _previous: ProposalState,
  formData: FormData,
): Promise<ProposalState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const listingId = text(formData, "listingId");
  const result = await submitProposal(agent, listingId, {
    valuation: text(formData, "valuation"),
    feeType: text(formData, "feeType"),
    feePercent: text(formData, "feePercent"),
    feeAmount: text(formData, "feeAmount"),
    contractMonths: text(formData, "contractMonths"),
    timelineWeeks: text(formData, "timelineWeeks"),
    terms: text(formData, "terms"),
    pitch: text(formData, "pitch"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/agent/marketplace/${listingId}`);
  revalidatePath("/agent/marketplace");
  return {
    kind: "done",
    message: result.data.created ? "Proposal sent to the Landlord." : "Proposal updated.",
  };
}

export async function withdrawProposalAction(
  _previous: ProposalState,
  formData: FormData,
): Promise<ProposalState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const result = await withdrawProposal(agent, text(formData, "proposalId"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/agent/marketplace/${text(formData, "listingId")}`);
  return { kind: "done", message: "Proposal withdrawn. You can send it again later." };
}

export async function answerQuestionAction(
  _previous: ProposalState,
  formData: FormData,
): Promise<ProposalState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const result = await answerQuestion(
    agent,
    text(formData, "questionId"),
    text(formData, "answer"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/agent/marketplace/${text(formData, "listingId")}`);
  return { kind: "done", message: "Answer sent." };
}

// ── Site visits (ADR-084) ───────────────────────────────────────────────

function refreshVisit(listingId: string) {
  revalidatePath(`/agent/marketplace/${listingId}`);
  revalidatePath("/agent/visits");
}

/** Ask to visit: one to three UK times and an optional note. */
export async function requestVisitAction(
  _previous: ProposalState,
  formData: FormData,
): Promise<ProposalState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const listingId = text(formData, "listingId");
  const result = await requestVisit(agent, listingId, {
    slots: formData.getAll("slot").map(String),
    message: text(formData, "message"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  refreshVisit(listingId);
  return { kind: "done", message: "Visit request sent to the landlord." };
}

/** Cancel an open request or confirmed visit, or mark a visit as done. */
export async function visitAction(
  _previous: ProposalState,
  formData: FormData,
): Promise<ProposalState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const visitId = text(formData, "visitId");
  const intent = text(formData, "intent");
  const result =
    intent === "done"
      ? await markVisitDone(agent, visitId)
      : await cancelVisitAsAgent(agent, visitId, text(formData, "reason"));
  if (!result.ok) return { kind: "error", message: result.error };
  refreshVisit(text(formData, "listingId"));
  return {
    kind: "done",
    message: intent === "done" ? "Marked as visited." : "Visit cancelled.",
  };
}
