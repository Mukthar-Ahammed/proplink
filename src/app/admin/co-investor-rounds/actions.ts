"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { decideCoInvestorProof } from "@/services/projects/coInvestorCompetition";

/**
 * ADR-103 Admin action: Co-Investor proof-of-funds checks (VERIFICATION).
 * Removing an offer lives under /admin/projects (PROJECT_OVERSIGHT). The
 * service checks the permission again.
 */

const BASE = "/admin/co-investor-rounds";
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function adminActor(permission: "VERIFICATION") {
  const authz = await requireAdminPermission(permission);
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  };
}

export async function decideCoInvestorProofAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("VERIFICATION");
  if (!actor) return { kind: "error", message: "You need the verification permission" };
  const approve = text(formData, "decision") === "approve";
  const reason = text(formData, "reason").trim();
  const result = await decideCoInvestorProof(actor, text(formData, "offerId"), {
    approve,
    ...(reason ? { reason } : {}),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  return { kind: "done", message: approve ? "Accepted." : "Not accepted." };
}
