"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import { raiseSolicitorConflict } from "@/services/projects/solicitorCompetition";

/**
 * The project's Lead Investor or Agent raises a conflict about the
 * Solicitor ranked first (ADR-099). The service checks they are this
 * project's Lead or Agent; the database allows one conflict per bid.
 */
export async function solicitorConflictAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const authz = await requireRole(Role.INVESTOR, Role.AGENT);
  if (!authz.ok) return { kind: "error", message: "Sign in to continue" };
  const { user } = authz.session;
  const projectId = String(formData.get("projectId") ?? "");
  const result = await raiseSolicitorConflict(
    { profileId: user.authUserId, legacyUserId: user.id, role: user.role },
    projectId,
    { note: String(formData.get("note") ?? "") },
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/investor/projects/${projectId}`);
  revalidatePath(`/agent/projects/${projectId}`);
  return {
    kind: "done",
    message: "Conflict raised. PropLink will review it before appointing.",
  };
}
