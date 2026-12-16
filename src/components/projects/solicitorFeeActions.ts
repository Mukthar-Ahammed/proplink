"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import type { Actor } from "@/services/projects/common";
import {
  cancelLegalPayment,
  confirmLegalPayment,
  issueInvoice,
  recordLegalPayment,
  refundInvoice,
  startInvoiceCheckout,
  startPayoutSetup,
  updateFeeSettings,
  voidInvoice,
} from "@/services/solicitorFees/fees";

/**
 * Solicitor fees (ADR-087). Each action resolves the signed-in actor with
 * requireRole (role and MFA checks); the service checks they are this
 * project's Solicitor, Lead Investor or an Admin with Solicitor management.
 */

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function actor(...roles: Role[]): Promise<Actor | null> {
  const authz = await requireRole(...roles);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

function refresh(formData: FormData) {
  const path = text(formData, "path");
  if (path.startsWith("/") && !path.startsWith("//")) revalidatePath(path);
}

const done = (message: string): ProjectFormState => ({ kind: "done", message });
const failed = (message: string): ProjectFormState => ({ kind: "error", message });

// ── Solicitor ────────────────────────────────────────────────────────────

export async function startPayoutSetupAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const solicitor = await actor(Role.SOLICITOR);
  if (!solicitor) return failed("Sign in as the project's solicitor");
  const result = await startPayoutSetup(solicitor, text(formData, "projectId"));
  if (!result.ok) return failed(result.error);
  redirect(result.data.url);
}

export async function issueInvoiceAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const solicitor = await actor(Role.SOLICITOR);
  if (!solicitor) return failed("Sign in as the project's solicitor");
  const result = await issueInvoice(solicitor, text(formData, "projectId"), {
    kind: text(formData, "kind"),
    reference: text(formData, "reference"),
    description: text(formData, "description"),
    amount: text(formData, "amount"),
  });
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Invoice sent. The Lead Investor has been told.");
}

export async function voidInvoiceAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const who = await actor(Role.SOLICITOR, Role.ADMIN);
  if (!who) return failed("Sign in as the project's solicitor");
  const result = await voidInvoice(
    who,
    text(formData, "invoiceId"),
    text(formData, "reason"),
  );
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Invoice cancelled.");
}

export async function recordLegalPaymentAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const solicitor = await actor(Role.SOLICITOR);
  if (!solicitor) return failed("Sign in as the project's solicitor");
  const result = await recordLegalPayment(solicitor, text(formData, "projectId"), {
    kind: text(formData, "kind"),
    amount: text(formData, "amount"),
    dueOn: text(formData, "dueOn"),
    note: text(formData, "note"),
  });
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Recorded. The Lead Investor has been told to pay your client account.");
}

export async function cancelLegalPaymentAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const who = await actor(Role.SOLICITOR, Role.ADMIN);
  if (!who) return failed("Sign in as the project's solicitor");
  const result = await cancelLegalPayment(
    who,
    text(formData, "paymentId"),
    text(formData, "reason"),
  );
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Cancelled.");
}

// ── Lead Investor ────────────────────────────────────────────────────────

export async function payInvoiceAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const lead = await actor(Role.INVESTOR);
  if (!lead) return failed("Sign in as the Lead Investor");
  const result = await startInvoiceCheckout(lead, text(formData, "invoiceId"));
  if (!result.ok) return failed(result.error);
  redirect(result.data.url);
}

export async function confirmLegalPaymentAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const lead = await actor(Role.INVESTOR);
  if (!lead) return failed("Sign in as the Lead Investor");
  const result = await confirmLegalPayment(lead, text(formData, "paymentId"));
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Thanks. The solicitor has been told to check it arrived.");
}

// ── Admin ────────────────────────────────────────────────────────────────

export async function refundInvoiceAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const admin = await actor(Role.ADMIN);
  if (!admin) return failed("Sign in as an Admin");
  const result = await refundInvoice(
    admin,
    text(formData, "invoiceId"),
    text(formData, "reason"),
  );
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Refunded in full. The firm's share was taken back.");
}

export async function updateFeeSettingsAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const admin = await actor(Role.ADMIN);
  if (!admin) return failed("Sign in as an Admin");
  const result = await updateFeeSettings(admin, {
    maxEngagementFee: text(formData, "maxEngagementFee"),
    maxCardPayment: text(formData, "maxCardPayment"),
  });
  if (!result.ok) return failed(result.error);
  refresh(formData);
  return done("Limits saved.");
}
