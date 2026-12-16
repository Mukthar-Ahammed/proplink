"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  recordClientPayment,
  recordSourceOfFundsCheck,
  voidClientPayment,
} from "@/services/projects/clientAccount";
import type { Actor } from "@/services/projects/common";

/**
 * Client-account actions (ADR-102). Each resolves the signed-in Solicitor
 * (role and MFA checks); every project rule is the service's.
 */

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function solicitor(): Promise<Actor | null> {
  const authz = await requireRole(Role.SOLICITOR);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

function finish(
  formData: FormData,
  result: { ok: true } | { ok: false; error: string },
  message: string,
): ProjectFormState {
  if (!result.ok) return { kind: "error", message: result.error };
  const path = text(formData, "path");
  if (path.startsWith("/") && !path.startsWith("//")) revalidatePath(path);
  return { kind: "done", message };
}

export async function sourceOfFundsAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const who = await solicitor();
  if (!who) return { kind: "error", message: "Sign in again" };
  return finish(
    formData,
    await recordSourceOfFundsCheck(who, text(formData, "pledgeId"), {
      status: text(formData, "status"),
      note: text(formData, "note"),
    }),
    "Source-of-funds check recorded.",
  );
}

export async function clientPaymentAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const who = await solicitor();
  if (!who) return { kind: "error", message: "Sign in again" };
  return finish(
    formData,
    await recordClientPayment(who, text(formData, "projectId"), {
      kind: text(formData, "kind"),
      payeeId: text(formData, "payeeId"),
      payeeName: text(formData, "payeeName"),
      amount: text(formData, "amount"),
      paidOn: text(formData, "paidOn"),
      reference: text(formData, "reference"),
    }),
    "Payment recorded.",
  );
}

export async function voidClientPaymentAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const who = await solicitor();
  if (!who) return { kind: "error", message: "Sign in again" };
  return finish(
    formData,
    await voidClientPayment(who, text(formData, "paymentId"), text(formData, "reason")),
    "Payment voided.",
  );
}
