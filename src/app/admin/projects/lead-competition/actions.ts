"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { overrideLeadWinner } from "@/services/projects/leadCompetition";
import { decideAppeal } from "@/services/scoring/runs";

/**
 * ADR-097 Admin actions needing project oversight: change a Lead round's
 * winner with a reason, and decide scoring appeals. Shown on
 * /admin/lead-competitions; the services check the permission again.
 */

const BASE = "/admin/lead-competitions";
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function adminActor(permission: "PROJECT_OVERSIGHT") {
  const authz = await requireAdminPermission(permission);
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  };
}

export async function overrideLeadAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("PROJECT_OVERSIGHT");
  if (!actor)
    return { kind: "error", message: "You need the project oversight permission" };
  const result = await overrideLeadWinner(
    actor,
    text(formData, "projectId"),
    text(formData, "proposalId"),
    text(formData, "reason"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  return { kind: "done", message: "Winner changed; the lead is offered to them." };
}

export async function decideAppealAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await adminActor("PROJECT_OVERSIGHT");
  if (!actor)
    return { kind: "error", message: "You need the project oversight permission" };
  const uphold = text(formData, "decision") === "uphold";
  const result = await decideAppeal(actor, text(formData, "appealId"), {
    uphold,
    note: text(formData, "note"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  return { kind: "done", message: uphold ? "Upheld." : "Rejected." };
}
