"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import {
  appointSolicitorWinner,
  excludeSolicitorWinner,
} from "@/services/projects/solicitorCompetition";

/**
 * ADR-099 Admin actions needing solicitor management: appoint the Solicitor
 * ranked first (through the existing instruction) or exclude them so the
 * next one wins. The services check the permission again.
 */

const BASE = "/admin/solicitors/competitions";
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function adminActor(permission: "SOLICITOR_MANAGEMENT") {
  const authz = await requireAdminPermission(permission);
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  };
}

export async function solicitorRoundAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("SOLICITOR_MANAGEMENT");
  if (!actor)
    return { kind: "error", message: "You need the solicitor management permission" };
  const projectId = text(formData, "projectId");
  const exclude = text(formData, "intent") === "exclude";
  const result = exclude
    ? await excludeSolicitorWinner(actor, projectId, text(formData, "reason"))
    : await appointSolicitorWinner(actor, projectId, text(formData, "reason"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  return {
    kind: "done",
    message: exclude
      ? "Excluded; the next-ranked bid is now first."
      : "Instructed. The Solicitor accepts in the app, which opens the project workspace.",
  };
}
