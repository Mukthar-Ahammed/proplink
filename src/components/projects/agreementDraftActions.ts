"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  approveAgreementDraft,
  discardAgreementDraft,
  saveAgreementDraft,
  startAgreementDraft,
} from "@/services/agreementDrafts/drafts";

/**
 * Agreement drafting actions (ADR-106). Thin: the signed-in Solicitor is
 * resolved here; every rule lives in the service.
 */
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

export async function agreementDraftAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const authz = await requireRole(Role.SOLICITOR);
  if (!authz.ok) return { kind: "error", message: "Sign in again" };
  const { user } = authz.session;
  const solicitor = {
    profileId: user.authUserId,
    legacyUserId: user.id,
    role: user.role,
  };
  const intent = text(formData, "intent");
  const draftId = text(formData, "draftId");
  let result: { ok: true } | { ok: false; error: string };
  let done: string;
  if (intent === "start") {
    const started = await startAgreementDraft(solicitor, text(formData, "projectId"), {
      kind: text(formData, "kind"),
    });
    result = started;
    done =
      started.ok && started.data.aiUsed
        ? "Draft started. AI filled it from the project's figures: check every line."
        : "Draft started from the project's figures. AI was not used.";
  } else if (intent === "save") {
    result = await saveAgreementDraft(solicitor, draftId, text(formData, "text"));
    done = "Saved.";
  } else if (intent === "approve") {
    result = await approveAgreementDraft(solicitor, draftId, text(formData, "text"));
    done = "Approved. You can now prepare the agreement from it below.";
  } else if (intent === "discard") {
    result = await discardAgreementDraft(solicitor, draftId);
    done = "Draft discarded.";
  } else {
    return { kind: "error", message: "Unknown action" };
  }
  if (!result.ok) return { kind: "error", message: result.error };
  const path = text(formData, "path");
  if (path.startsWith("/") && !path.startsWith("//")) revalidatePath(path);
  return { kind: "done", message: done };
}
