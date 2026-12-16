"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { overrideSolicitorWinner } from "@/services/projects/solicitorCompetition";

/**
 * ADR-099 Admin action needing project oversight: change a Solicitor round's
 * winner with a reason (recorded on the scoring run). Shown on
 * /admin/solicitors/competitions; the service checks the permission again.
 */

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function adminActor(permission: "PROJECT_OVERSIGHT") {
  const authz = await requireAdminPermission(permission);
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  };
}

export async function overrideSolicitorAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("PROJECT_OVERSIGHT");
  if (!actor)
    return { kind: "error", message: "You need the project oversight permission" };
  const result = await overrideSolicitorWinner(
    actor,
    text(formData, "projectId"),
    text(formData, "bidId"),
    text(formData, "reason"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/solicitors/competitions");
  return { kind: "done", message: "Winner changed." };
}
