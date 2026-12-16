"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { decideProof } from "@/services/projects/leadCompetition";

/**
 * ADR-097 Admin action: proof-of-funds checks (VERIFICATION). Winner
 * override and appeals live under /admin/projects (PROJECT_OVERSIGHT). The
 * service checks the permission again.
 */

const BASE = "/admin/lead-competitions";
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function adminActor(permission: "VERIFICATION") {
  const authz = await requireAdminPermission(permission);
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  };
}

export async function decideProofAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("VERIFICATION");
  if (!actor) return { kind: "error", message: "You need the verification permission" };
  const approve = text(formData, "decision") === "approve";
  const reason = text(formData, "reason").trim();
  const result = await decideProof(actor, text(formData, "proposalId"), {
    approve,
    ...(reason ? { reason } : {}),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  return { kind: "done", message: approve ? "Accepted." : "Not accepted." };
}
