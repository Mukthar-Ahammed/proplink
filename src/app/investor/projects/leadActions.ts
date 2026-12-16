"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import type { Actor } from "@/services/projects/common";
import {
  confirmLead,
  declineLead,
  leadRoundForInvestor,
  submitLeadProposal,
  withdrawLeadProposal,
} from "@/services/projects/leadCompetition";
import { fileAppeal } from "@/services/scoring/runs";

/**
 * Lead Investor competition actions (ADR-097): the sealed proposal, the
 * offered Lead's answer, and an appeal against one's own result. Every
 * rule is checked again in the service and the database.
 */

async function investorActor(): Promise<Actor | null> {
  const authz = await requireRole(Role.INVESTOR);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

const text = (formData: FormData, key: string) => {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
};

const path = (projectId: string) => `/investor/projects/${projectId}`;

export type LeadProposalInput = {
  plan: string;
  budget: string;
  timelineWeeks: string;
  coInvestorSharePercent: string;
  proofFileId: string;
};

/** Called by the proposal form once the proof of funds is uploaded. */
export async function submitLeadProposalAction(
  projectId: string,
  input: LeadProposalInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const investor = await investorActor();
  if (!investor) return { ok: false, error: "Sign in as an Investor" };
  const result = await submitLeadProposal(investor, projectId, {
    plan: input.plan,
    budget: input.budget,
    timelineWeeks: input.timelineWeeks,
    coInvestorSharePercent: input.coInvestorSharePercent,
    proofFileId: input.proofFileId,
  });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(path(projectId));
  return { ok: true };
}

export async function leadAnswerAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const investor = await investorActor();
  if (!investor) return { kind: "error", message: "Sign in as an Investor" };
  const projectId = text(formData, "projectId");
  const intent = text(formData, "intent");
  const result =
    intent === "confirm"
      ? await confirmLead(investor, projectId)
      : intent === "decline"
        ? await declineLead(investor, projectId)
        : intent === "withdraw"
          ? await withdrawLeadProposal(investor, projectId)
          : null;
  if (!result) return { kind: "error", message: "Unknown action" };
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(path(projectId));
  revalidatePath("/investor/projects");
  return {
    kind: "done",
    message:
      intent === "confirm"
        ? "Confirmed. You are this project's Lead Investor; pledge your share to open it to co-investors."
        : intent === "decline"
          ? "Declined. The next proposal is offered the lead."
          : "Your proposal is withdrawn.",
  };
}

/** Brief §7: appeal against one's own result in this project's round. */
export async function leadAppealAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const investor = await investorActor();
  if (!investor) return { kind: "error", message: "Sign in as an Investor" };
  const projectId = text(formData, "projectId");
  // The run comes from the Investor's own view, never from the form.
  const round = await leadRoundForInvestor(investor, projectId);
  if (!round?.own) return { kind: "error", message: "There is no result to appeal" };
  if (round.own.appealed) return { kind: "error", message: "You have already appealed" };
  const result = await fileAppeal(investor.profileId, round.own.runId, {
    reason: text(formData, "reason"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(path(projectId));
  return { kind: "done", message: "Appeal sent. PropLink will review it and reply." };
}
