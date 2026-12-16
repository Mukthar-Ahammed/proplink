"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { excludeCoInvestorOffer } from "@/services/projects/coInvestorCompetition";

/**
 * ADR-103 Admin action needing project oversight: remove an obvious problem
 * from a Co-Investor round, with a reason (Brief §4 step 9). Shown on
 * /admin/co-investor-rounds; the service checks the permission again.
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

export async function excludeCoInvestorOfferAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("PROJECT_OVERSIGHT");
  if (!actor)
    return { kind: "error", message: "You need the project oversight permission" };
  const result = await excludeCoInvestorOffer(
    actor,
    text(formData, "offerId"),
    text(formData, "reason"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/co-investor-rounds");
  return { kind: "done", message: "Offer removed." };
}
