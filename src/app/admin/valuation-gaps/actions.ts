"use server";

import { revalidatePath } from "next/cache";

import { requireAdminPermission } from "@/lib/authz";
import { reviewValuationGapAlert } from "@/services/landlord/priceAgreement";

export type GapReviewState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

/** ADR-093: mark a valuation-gap alert as dealt with (listing moderation). */
export async function reviewGapAction(
  _previous: GapReviewState,
  formData: FormData,
): Promise<GapReviewState> {
  const authz = await requireAdminPermission("LISTING_MODERATION");
  if (!authz.ok) {
    return { kind: "error", message: "You need the listing moderation permission" };
  }
  const result = await reviewValuationGapAlert(
    { profileId: authz.session.user.authUserId, legacyUserId: authz.session.user.id },
    text(formData, "alertId"),
    text(formData, "note"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/valuation-gaps");
  return { kind: "done", message: "Marked as reviewed." };
}
