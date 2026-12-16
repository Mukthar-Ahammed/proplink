"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  submitCoInvestorOffer,
  withdrawCoInvestorOffer,
} from "@/services/projects/coInvestorCompetition";
import type { Actor } from "@/services/projects/common";

/**
 * Co-Investor offer actions (ADR-103). Every rule is checked again in the
 * service and the database.
 */

async function investorActor(): Promise<Actor | null> {
  const authz = await requireRole(Role.INVESTOR);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

const path = (projectId: string) => `/investor/projects/${projectId}`;

export type CoInvestorOfferInput = {
  amount: string;
  sharePercent: string;
  proofFileId: string;
};

/** Called by the offer form once any proof of funds is uploaded. */
export async function submitCoInvestorOfferAction(
  projectId: string,
  input: CoInvestorOfferInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const investor = await investorActor();
  if (!investor) return { ok: false, error: "Sign in as an Investor" };
  const result = await submitCoInvestorOffer(investor, projectId, {
    amount: input.amount,
    sharePercent: input.sharePercent,
    proofFileId: input.proofFileId,
  });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(path(projectId));
  return { ok: true };
}

export async function withdrawCoInvestorOfferAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const investor = await investorActor();
  if (!investor) return { kind: "error", message: "Sign in as an Investor" };
  const projectId = String(formData.get("projectId") ?? "");
  const result = await withdrawCoInvestorOffer(investor, projectId);
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(path(projectId));
  return { kind: "done", message: "Offer withdrawn." };
}
