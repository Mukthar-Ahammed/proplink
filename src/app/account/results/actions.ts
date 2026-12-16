"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { auth } from "@/lib/auth";
import { fileAppeal } from "@/services/scoring/runs";

/**
 * Appeal against one's own automatic result in any competition (Brief v3.0
 * §7, §14; ADR-108). The service checks that the member took part in the
 * run and allows one appeal per run.
 */
export async function resultAppealAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const session = await auth();
  if (!session?.user) return { kind: "error", message: "Sign in to appeal" };
  const runId = z.uuid().safeParse(formData.get("runId"));
  if (!runId.success) return { kind: "error", message: "Result not found" };
  const reason = formData.get("reason");
  const result = await fileAppeal(session.user.authUserId, runId.data, {
    reason: typeof reason === "string" ? reason : "",
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/account/results");
  return { kind: "done", message: "Appeal sent. PropLink will review it and reply." };
}
