"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  submitSolicitorBid,
  withdrawSolicitorBid,
} from "@/services/projects/solicitorCompetition";

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

/**
 * The Solicitor bids for a project (ADR-099). requireRole checks the role and
 * the second factor; the service checks eligibility, the window and the
 * figures, and the database refuses anything after close.
 */
export async function solicitorBidAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const authz = await requireRole(Role.SOLICITOR);
  if (!authz.ok) return { kind: "error", message: "Sign in as a Solicitor" };
  const { user } = authz.session;
  const actor = { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
  const projectId = text(formData, "projectId");
  if (text(formData, "intent") === "withdraw") {
    const withdrawn = await withdrawSolicitorBid(actor, projectId);
    if (!withdrawn.ok) return { kind: "error", message: withdrawn.error };
    revalidatePath("/solicitor");
    return { kind: "done", message: "Bid withdrawn." };
  }
  const result = await submitSolicitorBid(actor, projectId, {
    fee: text(formData, "fee").replace(/[£,\s]/g, ""),
    disbursements: text(formData, "disbursements").replace(/[£,\s]/g, "") || "0",
    disbursementsNote: text(formData, "disbursementsNote"),
    noConflict: formData.get("noConflict") === "on",
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/solicitor");
  return {
    kind: "done",
    message: "Bid saved. Bids stay sealed until the window closes.",
  };
}
