"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireAdminPermission } from "@/lib/authz";
import { announceSafely, type Actor } from "@/services/projects/common";
import {
  endSolicitor,
  inviteSolicitor,
  resendSolicitorInvite,
} from "@/services/projects/solicitors";
import { rejectSolicitorChoice } from "@/services/projects/solicitorSelection";
import {
  requestFirmNomination,
  resendFirmNomination,
  withdrawFirmNomination,
} from "@/services/projects/solicitorNominations";
import { decideNomination } from "@/services/projects/lead";
import { announceProject, publishProject } from "@/services/projects/projects";

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

/** Phase 6 (ADR-058): each action names the Admin permission it needs. */
async function adminActor(
  permission: "PROJECT_OVERSIGHT" | "SOLICITOR_MANAGEMENT" = "PROJECT_OVERSIGHT",
): Promise<Actor | null> {
  const authz = await requireAdminPermission(permission);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

const TERMS = [
  "title",
  "summary",
  "mode",
  "capitalRequired",
  "minimumPledge",
  "fundingDeadline",
  "purchase",
  "marketValue",
  "expectedProfit",
  "expectedMonths",
] as const;

/** TRD matrix: Admin publishes on the mandated Agent's behalf, audited. */
export async function adminPublishProjectAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const admin = await adminActor();
  if (!admin) return { kind: "error", message: "Admin access required" };
  const result = await publishProject(
    admin,
    text(formData, "mandateId"),
    Object.fromEntries(TERMS.map((key) => [key, text(formData, key)])),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  const { projectId } = result.data;
  after(() => announceSafely(() => announceProject(projectId)));
  revalidatePath("/admin/projects");
  redirect(`/admin/projects/${projectId}`);
}

/** OD-13: approve or reject an accepted Lead nomination. */
export async function decideNominationAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const admin = await adminActor();
  if (!admin) return { kind: "error", message: "Admin access required" };
  const approve = text(formData, "decision") === "approve";
  const result = await decideNomination(
    admin,
    text(formData, "nominationId"),
    approve,
    text(formData, "reason"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  const projectId = text(formData, "projectId");
  // ADR-088: interested investors hear the round is open when the Lead
  // pledges (investor pledge action), not here.
  revalidatePath("/admin/projects");
  revalidatePath(`/admin/projects/${projectId}`);
  return {
    kind: "done",
    message: approve
      ? "Lead confirmed. The Lead pledges first; co-investors can then pledge the rest."
      : "Rejected.",
  };
}

/** Task 5: appoint, re-invite or end the project's Solicitor (audited). */
export async function solicitorAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const admin = await adminActor("SOLICITOR_MANAGEMENT");
  if (!admin) return { kind: "error", message: "Admin access required" };
  const projectId = text(formData, "projectId");
  const intent = text(formData, "intent");
  if (intent === "reject-choice") {
    const rejected = await rejectSolicitorChoice(
      admin,
      text(formData, "selectionId"),
      text(formData, "reason"),
    );
    if (!rejected.ok) return { kind: "error", message: rejected.error };
    revalidatePath(`/admin/projects/${projectId}`);
    return { kind: "done", message: "Turned down. The Lead Investor has been told." };
  }
  if (intent === "end") {
    const ended = await endSolicitor(
      admin,
      text(formData, "solicitorId"),
      text(formData, "reason"),
    );
    if (!ended.ok) return { kind: "error", message: ended.error };
    revalidatePath(`/admin/projects/${projectId}`);
    return { kind: "done", message: "Ended." };
  }
  // ADR-090: appoint the firm and let it name its own Solicitor.
  if (intent === "ask-firm" || intent === "reask-firm") {
    const asked =
      intent === "ask-firm"
        ? await requestFirmNomination(admin, projectId, {
            firmId: text(formData, "firmId"),
            overrideReason: text(formData, "overrideReason"),
          })
        : await resendFirmNomination(admin, text(formData, "nominationId"));
    if (!asked.ok) return { kind: "error", message: asked.error };
    revalidatePath(`/admin/projects/${projectId}`);
    const link = asked.data.devNominationUrl
      ? ` Development link: ${asked.data.devNominationUrl}`
      : "";
    return {
      kind: "done",
      message: asked.data.emailed
        ? `Firm appointed. ${asked.data.sentTo} has been asked to name the Solicitor.${link}`
        : `Saved, but the email to ${asked.data.sentTo} could not be sent; use Re-send.${link}`,
    };
  }
  if (intent === "withdraw-firm") {
    const withdrawn = await withdrawFirmNomination(
      admin,
      text(formData, "nominationId"),
      text(formData, "reason"),
    );
    if (!withdrawn.ok) return { kind: "error", message: withdrawn.error };
    revalidatePath(`/admin/projects/${projectId}`);
    return {
      kind: "done",
      message: "Request withdrawn. The firm's link no longer works.",
    };
  }
  const result =
    intent === "invite"
      ? await inviteSolicitor(admin, projectId, {
          email: text(formData, "email"),
          name: text(formData, "name"),
          firmId: text(formData, "firmId"),
          overrideReason: text(formData, "overrideReason"),
        })
      : await resendSolicitorInvite(admin, text(formData, "solicitorId"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/admin/projects/${projectId}`);
  const link = result.data.devInviteUrl
    ? ` Development link: ${result.data.devInviteUrl}`
    : "";
  return {
    kind: "done",
    message: result.data.emailed
      ? result.data.instructed
        ? "Instruction sent: the Solicitor accepts it in their account."
        : `Invitation sent.${link}`
      : `Saved, but the email could not be sent; use Re-send.${link}`,
  };
}
