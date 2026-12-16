"use server";

import { revalidatePath } from "next/cache";

import { requireAdminPermission } from "@/lib/authz";
import {
  adminDocumentLink,
  attachDocumentByAdmin,
  decideApplication,
  decideFeeSchedule,
} from "@/services/solicitorMembership/membership";
import { sendAdminSupportMessage } from "@/services/solicitorMembership/supportChat";
import type { SupportFormState } from "@/components/solicitors/SupportThread";

export type AdminSolicitorState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

const BASE = "/admin/solicitor-applications";
const DENIED = {
  kind: "error",
  message: "You need the solicitor management permission",
} as const;
const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function admin() {
  const authz = await requireAdminPermission("SOLICITOR_MANAGEMENT");
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  };
}

/** ADR-095: approve, ask for changes or refuse a Solicitor's application. */
export async function decideApplicationAction(
  _previous: AdminSolicitorState,
  formData: FormData,
): Promise<AdminSolicitorState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const id = text(formData, "applicationId");
  const decision = text(formData, "decision");
  if (decision !== "approve" && decision !== "changes" && decision !== "reject") {
    return { kind: "error", message: "Choose a decision" };
  }
  const result = await decideApplication(actor, id, decision, {
    note: text(formData, "note"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  revalidatePath(`${BASE}/${id}`);
  const done = {
    approve: "Approved.",
    changes: "Changes requested.",
    reject: "Refused.",
  };
  return { kind: "done", message: done[decision] };
}

/** ADR-095: check a later fee-schedule version from an approved Solicitor. */
export async function decideFeeScheduleAction(
  _previous: AdminSolicitorState,
  formData: FormData,
): Promise<AdminSolicitorState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const approve = text(formData, "decision") === "approve";
  const result = await decideFeeSchedule(actor, text(formData, "scheduleId"), approve, {
    note: text(formData, "note"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(BASE);
  return {
    kind: "done",
    message: approve ? "Fee schedule approved." : "Fee schedule refused.",
  };
}

/** Reply in an applicant's support chat, for PropLink. */
export async function sendSupportReplyAction(
  _previous: SupportFormState,
  formData: FormData,
): Promise<SupportFormState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const id = text(formData, "applicationId");
  const result = await sendAdminSupportMessage(actor, id, text(formData, "body"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`${BASE}/${id}`);
  return { kind: "sent" };
}

/** Opens a document: a 5-minute link, and an audit entry for the view. */
export async function openDocumentAction(
  documentId: string,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const actor = await admin();
  if (!actor) return { ok: false, error: DENIED.message };
  const result = await adminDocumentLink(actor, documentId);
  return result.ok
    ? { ok: true, url: result.data.url }
    : { ok: false, error: result.error };
}

/** Brief §6: an Admin moves a document the applicant could not upload into the app. */
export async function attachForApplicantAction(
  applicationId: string,
  kind: string,
  fileId: string,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await admin();
  if (!actor) return { ok: false, error: DENIED.message };
  const result = await attachDocumentByAdmin(actor, applicationId, { kind, fileId });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(`${BASE}/${applicationId}`);
  return { ok: true };
}
