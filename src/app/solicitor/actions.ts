"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import { respondToInstruction } from "@/services/projects/solicitors";

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

/**
 * The Solicitor accepts or declines a project instruction (ADR-086 S2).
 * requireRole checks the role and the second factor; the service checks it
 * is this Solicitor's own pending instruction.
 */
export async function instructionAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const authz = await requireRole(Role.SOLICITOR);
  if (!authz.ok) return { kind: "error", message: "Sign in as a Solicitor" };
  const { user } = authz.session;
  const accept = text(formData, "intent") === "accept";
  const result = await respondToInstruction(
    { profileId: user.authUserId, legacyUserId: user.id, role: user.role },
    text(formData, "appointmentId"),
    {
      accept,
      reason: text(formData, "reason"),
      noConflict: formData.get("noConflict") === "on",
      feeQuote: text(formData, "feeQuote"),
      feeQuoteNote: text(formData, "feeQuoteNote"),
    },
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/solicitor");
  if (accept) redirect(`/solicitor/projects/${result.data.projectId}`);
  return { kind: "done", message: "Declined. PropLink has been told." };
}
