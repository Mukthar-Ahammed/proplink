"use server";

import { revalidatePath } from "next/cache";

import { requireAdminPermission } from "@/lib/authz";
import {
  resolveVisitDispute,
  updateSiteVisitSettings,
  type AdminActor,
} from "@/services/landlord/siteVisits";

export type VisitAdminState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

/** The Site visits area needs case management; changing the rules also
 * needs listing moderation, which the service checks. */
async function admin() {
  const authz = await requireAdminPermission("CASE_MANAGEMENT");
  if (!authz.ok) return null;
  return {
    profileId: authz.session.user.authUserId,
    legacyUserId: authz.session.user.id,
  } satisfies AdminActor;
}

/** ADR-084: decide a disputed site visit (case management). */
export async function resolveVisitAction(
  _previous: VisitAdminState,
  formData: FormData,
): Promise<VisitAdminState> {
  const actor = await admin();
  if (!actor)
    return { kind: "error", message: "You need the case management permission" };
  const result = await resolveVisitDispute(actor, text(formData, "visitId"), {
    outcome: text(formData, "outcome"),
    resolution: text(formData, "resolution"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/site-visits");
  return { kind: "done", message: "Decision saved; both sides have been told." };
}

/** OD-39: visit limits (listing moderation). */
export async function saveVisitSettingsAction(
  _previous: VisitAdminState,
  formData: FormData,
): Promise<VisitAdminState> {
  const actor = await admin();
  if (!actor)
    return { kind: "error", message: "You need the case management permission" };
  const result = await updateSiteVisitSettings(actor, {
    maxOpenPerListing: text(formData, "maxOpenPerListing"),
    maxOpenPerAgent: text(formData, "maxOpenPerAgent"),
    minNoticeHours: text(formData, "minNoticeHours"),
    maxDaysAhead: text(formData, "maxDaysAhead"),
    disputeWindowHours: text(formData, "disputeWindowHours"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/site-visits");
  return { kind: "done", message: "Saved." };
}
