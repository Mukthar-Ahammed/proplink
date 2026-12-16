"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAdminPermission } from "@/lib/authz";
import {
  approveFirm,
  createFirm,
  removeFirm,
  suspendFirm,
  updateFirm,
} from "@/services/projects/solicitorFirms";

export type FirmFormState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

/** The Solicitor panel needs the Solicitor management permission (ADR-086). */
async function admin() {
  const authz = await requireAdminPermission("SOLICITOR_MANAGEMENT");
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
    role: authz.session.user.role,
  };
}

const DENIED: FirmFormState = {
  kind: "error",
  message: "You need the Solicitor management permission",
};

function details(formData: FormData) {
  return {
    name: text(formData, "name"),
    sraNumber: text(formData, "sraNumber"),
    officeAddress: text(formData, "officeAddress"),
    contactEmail: text(formData, "contactEmail"),
    insuranceRenewsOn: text(formData, "insuranceRenewsOn"),
  };
}

export async function addFirmAction(
  _previous: FirmFormState,
  formData: FormData,
): Promise<FirmFormState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const result = await createFirm(actor, details(formData));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/solicitors");
  redirect(`/admin/solicitors/${result.data.firmId}`);
}

export async function updateFirmAction(
  _previous: FirmFormState,
  formData: FormData,
): Promise<FirmFormState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const firmId = text(formData, "firmId");
  const result = await updateFirm(actor, firmId, details(formData));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/admin/solicitors/${firmId}`);
  revalidatePath("/admin/solicitors");
  return {
    kind: "done",
    message: result.data.needsCheck
      ? "Saved. The SRA number changed, so the firm needs checking again before new appointments."
      : "Saved.",
  };
}

export async function approveFirmAction(
  _previous: FirmFormState,
  formData: FormData,
): Promise<FirmFormState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const firmId = text(formData, "firmId");
  const result = await approveFirm(actor, firmId, {
    registerChecked: formData.get("registerChecked") === "on",
    checkNote: text(formData, "checkNote"),
    insuranceRenewsOn: text(formData, "insuranceRenewsOn"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/admin/solicitors/${firmId}`);
  revalidatePath("/admin/solicitors");
  return { kind: "done", message: "Approved. Solicitors can now be appointed from it." };
}

export async function firmStatusAction(
  _previous: FirmFormState,
  formData: FormData,
): Promise<FirmFormState> {
  const actor = await admin();
  if (!actor) return DENIED;
  const firmId = text(formData, "firmId");
  const intent = text(formData, "intent");
  const reason = text(formData, "reason");
  const result =
    intent === "remove"
      ? await removeFirm(actor, firmId, reason)
      : await suspendFirm(actor, firmId, reason);
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/admin/solicitors/${firmId}`);
  revalidatePath("/admin/solicitors");
  const live = result.data.liveAppointments;
  return {
    kind: "done",
    message:
      intent === "remove"
        ? "Removed from the panel."
        : live > 0
          ? `Suspended. It has ${live} live appointment${live === 1 ? "" : "s"}: decide each project below.`
          : "Suspended.",
  };
}
