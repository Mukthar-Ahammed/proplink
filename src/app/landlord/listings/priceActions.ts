"use server";

import { revalidatePath } from "next/cache";

import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import type { LandlordActor } from "@/services/landlord/listings";
import {
  agreePrice,
  respondToRicsOffer,
  setAskingPrice,
} from "@/services/landlord/priceAgreement";

export type PriceFormState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "saved"; message: string };

async function landlord(): Promise<LandlordActor | null> {
  const authz = await requireRole(Role.LANDLORD);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return {
    profileId: user.authUserId,
    legacyUserId: user.id,
    role: user.role,
    kycStatus: user.kycStatus,
  };
}

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

function refresh(listingId: string) {
  revalidatePath(`/landlord/listings/${listingId}`);
}

/** Set or clear the asking price (ADR-093). */
export async function setAskingPriceAction(
  _previous: PriceFormState,
  formData: FormData,
): Promise<PriceFormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const listingId = text(formData, "listingId");
  const result = await setAskingPrice(actor, listingId, text(formData, "askingPrice"));
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(listingId);
  return { kind: "saved", message: "Asking price saved." };
}

/** Agree the price in the mandated Agent's latest report (ADR-093). */
export async function agreePriceAction(
  _previous: PriceFormState,
  formData: FormData,
): Promise<PriceFormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const listingId = text(formData, "listingId");
  const result = await agreePrice(actor, listingId, {
    reportVersion: text(formData, "reportVersion"),
    priceGBP: text(formData, "priceGBP"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(listingId);
  revalidatePath("/agent/projects");
  return { kind: "saved", message: "Price agreed. Your agent can now publish." };
}

/** Answer the independent RICS valuation offer (recorded only; ADR-093). */
export async function ricsOfferAction(
  _previous: PriceFormState,
  formData: FormData,
): Promise<PriceFormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const listingId = text(formData, "listingId");
  const result = await respondToRicsOffer(
    actor,
    text(formData, "alertId"),
    text(formData, "wanted"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(listingId);
  return { kind: "saved", message: "Thanks, we've recorded your answer." };
}
