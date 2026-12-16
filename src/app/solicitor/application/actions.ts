"use server";

import { revalidatePath } from "next/cache";

import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  attachDocument,
  MAX_FEE_ITEMS,
  removeDocument,
  saveApplication,
  submitApplication,
  submitFeeSchedule,
  type SolicitorActor,
} from "@/services/solicitorMembership/membership";
import { sendMySupportMessage } from "@/services/solicitorMembership/supportChat";
import type { SupportFormState } from "@/components/solicitors/SupportThread";

export type ApplicationFormState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "saved"; message: string };

const PATH = "/solicitor/application";

async function solicitor(): Promise<SolicitorActor | null> {
  const authz = await requireRole(Role.SOLICITOR);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");
const NOT_SIGNED_IN = { kind: "error", message: "Sign in as a Solicitor" } as const;

export async function saveApplicationAction(
  _previous: ApplicationFormState,
  formData: FormData,
): Promise<ApplicationFormState> {
  const actor = await solicitor();
  if (!actor) return NOT_SIGNED_IN;
  const result = await saveApplication(actor, {
    firmName: text(formData, "firmName"),
    sraFirmNumber: text(formData, "sraFirmNumber"),
    sraSolicitorId: text(formData, "sraSolicitorId"),
    officeAddress: text(formData, "officeAddress"),
    regions: formData.getAll("regions").map(String),
    experienceYears: text(formData, "experienceYears"),
    workTypes: formData.getAll("workTypes").map(String),
    insurerName: text(formData, "insurerName"),
    insuranceCover: text(formData, "insuranceCover"),
    insuranceRenewsOn: text(formData, "insuranceRenewsOn"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(PATH);
  return { kind: "saved", message: "Saved." };
}

export async function submitFeeScheduleAction(
  _previous: ApplicationFormState,
  formData: FormData,
): Promise<ApplicationFormState> {
  const actor = await solicitor();
  if (!actor) return NOT_SIGNED_IN;
  const items = [];
  for (let i = 0; i < MAX_FEE_ITEMS; i++) {
    const label = text(formData, `fee-${i}-label`).trim();
    const amount = text(formData, `fee-${i}-amount`).trim();
    if (!label && !amount) continue;
    items.push({ kind: text(formData, `fee-${i}-kind`), label, amount });
  }
  const result = await submitFeeSchedule(actor, { note: text(formData, "note"), items });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(PATH);
  return { kind: "saved", message: `Fee schedule version ${result.data.version} saved.` };
}

export async function submitApplicationAction(): Promise<ApplicationFormState> {
  const actor = await solicitor();
  if (!actor) return NOT_SIGNED_IN;
  const result = await submitApplication(actor);
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(PATH);
  return { kind: "saved", message: "Sent. PropLink will email you when it is checked." };
}

export async function removeDocumentAction(
  _previous: ApplicationFormState,
  formData: FormData,
): Promise<ApplicationFormState> {
  const actor = await solicitor();
  if (!actor) return NOT_SIGNED_IN;
  const result = await removeDocument(actor, text(formData, "documentId"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(PATH);
  return { kind: "saved", message: "Removed." };
}

/** The applicant's support chat with PropLink (no subscription needed). */
export async function sendSupportAction(
  _previous: SupportFormState,
  formData: FormData,
): Promise<SupportFormState> {
  const actor = await solicitor();
  if (!actor) return NOT_SIGNED_IN;
  const result = await sendMySupportMessage(actor, text(formData, "body"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(PATH);
  return { kind: "sent" };
}

/** Called after the file went through /api/uploads/files (scanned, private). */
export async function attachDocumentAction(
  kind: string,
  fileId: string,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await solicitor();
  if (!actor) return { ok: false, error: NOT_SIGNED_IN.message };
  const result = await attachDocument(actor, { kind, fileId });
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(PATH);
  return { ok: true };
}
