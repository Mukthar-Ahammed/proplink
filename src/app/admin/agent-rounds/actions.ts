"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { overrideAgentRound } from "@/services/landlord/agentCompetition";

/**
 * ADR-110: an Admin with project oversight changes which agent a scored
 * round ranks first, with a reason. The service checks the permission again.
 */

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

export async function overrideAgentRoundAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const authz = await requireAdminPermission("PROJECT_OVERSIGHT");
  if (!authz.ok) {
    return { kind: "error", message: "You need the project oversight permission" };
  }
  const result = await overrideAgentRound(
    { profileId: authz.session.user.authUserId, legacyUserId: authz.session.user.id },
    text(formData, "roundId"),
    text(formData, "proposalId"),
    text(formData, "reason"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/agent-rounds");
  return {
    kind: "done",
    message: "Top-ranked agent changed. The landlord sees it and was emailed.",
  };
}
