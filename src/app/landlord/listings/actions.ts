"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { announceReturnToPool, announceSafely } from "@/services/landlord/announcements";
import { redirect } from "next/navigation";

import { LandlordListingFileKind, Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import {
  attachFile,
  createDraft,
  deleteOwnDraft,
  detachOwnFile,
  regenerateOwnListingText,
  submitOwnListing,
  updateOwnListing,
  withdrawOwnListing,
  type LandlordActor,
} from "@/services/landlord/listings";
import { shortlistAgent } from "@/services/landlord/agentCompetition";
import { askQuestion, declineProposal } from "@/services/landlord/marketplace";
import {
  acceptVisit,
  cancelVisitAsLandlord,
  declineVisit,
  disputeVisit,
} from "@/services/landlord/siteVisits";
import { lookupPostcodeForUser } from "@/services/maps/postcodeLookup";
import {
  attachContract,
  chooseAgent,
  closeMandate,
  terminateMandate,
  withdrawOffer,
} from "@/services/landlord/mandates";

export type FormState =
  { kind: "idle" } | { kind: "error"; message: string } | { kind: "saved" };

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

function fieldsFrom(formData: FormData) {
  const kind = text(formData, "propertyKind");
  const outcome = text(formData, "desiredOutcome");
  const area = text(formData, "landAreaSqm").trim();
  return {
    title: text(formData, "title"),
    addressLine1: text(formData, "addressLine1"),
    city: text(formData, "city"),
    postcode: text(formData, "postcode"),
    propertyKind: kind || null,
    propertyType: text(formData, "propertyType"),
    description: text(formData, "description"),
    defects: text(formData, "defects"),
    requiredWork: text(formData, "requiredWork"),
    landAreaSqm: area ? area : null,
    desiredOutcome: outcome || null,
    conditionTags: formData.getAll("conditionTags").map(String),
    conditionNote: text(formData, "conditionNote"),
  };
}

export async function createListingAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const area = text(formData, "landAreaSqm").trim();
  const result = await createDraft(actor, {
    postcode: text(formData, "postcode"),
    addressLine1: text(formData, "addressLine1"),
    city: text(formData, "city"),
    propertyKind: text(formData, "propertyKind"),
    propertyType: text(formData, "propertyType"),
    conditionTags: formData.getAll("conditionTags").map(String),
    conditionNote: text(formData, "conditionNote"),
    desiredOutcome: text(formData, "desiredOutcome"),
    landAreaSqm: area ? area : null,
  });
  if (!result.ok) return { kind: "error", message: result.error };
  redirect(`/landlord/listings/${result.data.id}`);
}

export async function saveListingAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const id = text(formData, "id");
  const result = await updateOwnListing(actor, id, fieldsFrom(formData));
  if (!result.ok) return { kind: "error", message: result.error };
  if (text(formData, "intent") === "rewrite") {
    const rewritten = await regenerateOwnListingText(actor, id);
    if (!rewritten.ok) return { kind: "error", message: rewritten.error };
  }
  revalidatePath(`/landlord/listings/${id}`);
  return { kind: "saved" };
}

/** Called after a successful upload through the secure pipeline. */
export async function attachFileAction(
  listingId: string,
  fileId: string,
  kind: string,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await landlord();
  if (!actor) return { ok: false, error: "Sign in as a Landlord" };
  const result = await attachFile(
    actor,
    listingId,
    fileId,
    kind as LandlordListingFileKind,
    {
      ownerId: actor.profileId,
    },
  );
  if (!result.ok) return { ok: false, error: result.error };
  revalidatePath(`/landlord/listings/${listingId}`);
  return { ok: true };
}

export async function detachFileAction(formData: FormData): Promise<void> {
  const actor = await landlord();
  if (!actor) return;
  const listingId = text(formData, "listingId");
  await detachOwnFile(actor, listingId, text(formData, "fileId"));
  revalidatePath(`/landlord/listings/${listingId}`);
}

export async function submitListingAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const id = text(formData, "id");
  const result = await submitOwnListing(actor, id, {
    detailsConfirmed: text(formData, "detailsConfirmed") === "yes",
  });
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/landlord/listings/${id}`);
  revalidatePath("/landlord");
  return { kind: "saved" };
}

export async function withdrawListingAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const id = text(formData, "id");
  const result = await withdrawOwnListing(actor, id);
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/landlord/listings/${id}`);
  revalidatePath("/landlord");
  return { kind: "saved" };
}

export async function deleteDraftAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const result = await deleteOwnDraft(actor, text(formData, "id"));
  if (!result.ok) return { kind: "error", message: result.error };
  redirect("/landlord/listings");
}

/** Structured question on an Agent's proposal (Phase 2 Task 5; not chat). */
export async function askQuestionAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const result = await askQuestion(
    actor,
    text(formData, "proposalId"),
    text(formData, "question"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/landlord/listings/${text(formData, "listingId")}/proposals`);
  return { kind: "saved" };
}

export async function declineProposalAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const result = await declineProposal(actor, text(formData, "proposalId"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/landlord/listings/${text(formData, "listingId")}/proposals`);
  return { kind: "saved" };
}

export type PostcodeLookupState =
  | { status: "found"; postcode: string; town: string | null; region: string | null }
  | { status: "error"; message: string };

/**
 * Postcode → area for the form (ADR-083). Signed-in Landlords only and rate
 * limited; returns the area, never a street address. The server looks the
 * postcode up again on save, so nothing here is trusted.
 */
export async function lookupPostcodeAction(raw: unknown): Promise<PostcodeLookupState> {
  const actor = await landlord();
  if (!actor) return { status: "error", message: "Sign in as a Landlord" };
  const result = await lookupPostcodeForUser(actor.profileId, raw);
  switch (result.status) {
    case "found":
      return {
        status: "found",
        postcode: result.location.postcode,
        town: result.location.adminDistrict,
        region: result.location.region,
      };
    case "invalid":
      return { status: "error", message: "Enter a valid UK postcode, e.g. LS1 1AA" };
    case "not_found":
      return {
        status: "error",
        message: "We couldn't find that postcode. Check it and try again.",
      };
    case "rate_limited":
      return {
        status: "error",
        message: "Too many lookups. Wait a minute and try again.",
      };
    case "unavailable":
      return {
        status: "error",
        message: "Postcode lookup is unavailable right now. Type the town yourself.",
      };
  }
}

// ── Exclusive mandate (Phase 2 Task 6) ──────────────────────────────────

function refreshMandatePages(formData: FormData) {
  const listingId = text(formData, "listingId");
  revalidatePath(`/landlord/listings/${listingId}/proposals`);
  revalidatePath(`/landlord/listings/${listingId}`);
  revalidatePath("/landlord");
}

/** Choose one Agent: offers them the exclusive mandate. */
export async function chooseAgentAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const result = await chooseAgent(actor, text(formData, "proposalId"), {
    renewalTerms: text(formData, "renewalTerms"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  refreshMandatePages(formData);
  return { kind: "saved" };
}

/** Withdraw an unanswered offer, close at contract end, or terminate with a reason. */
export async function mandateAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const mandateId = text(formData, "mandateId");
  const intent = text(formData, "intent");
  const result =
    intent === "withdraw"
      ? await withdrawOffer(actor, mandateId)
      : intent === "close"
        ? await closeMandate(actor, mandateId)
        : await terminateMandate(actor, mandateId, text(formData, "reason"));
  if (!result.ok) return { kind: "error", message: result.error };
  if (intent !== "withdraw") {
    // Task 8 / Q9: the listing is back in the pool; tell verified Agents.
    after(() => announceSafely(() => announceReturnToPool(mandateId)));
  }
  refreshMandatePages(formData);
  return { kind: "saved" };
}

/** Called after the contract was uploaded through the secure pipeline. */
export async function attachMandateContractAction(
  mandateId: string,
  fileId: string,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await landlord();
  if (!actor) return { ok: false, error: "Sign in as a Landlord" };
  const result = await attachContract(actor, mandateId, fileId);
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

// ── Site visits (ADR-084) ───────────────────────────────────────────────

/**
 * Accept (one of the suggested times; shares the full address with that
 * agent), decline, cancel, or dispute a visit marked as done.
 */
export async function siteVisitAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const visitId = text(formData, "visitId");
  const intent = text(formData, "intent");
  const result =
    intent === "accept"
      ? await acceptVisit(actor, visitId, {
          slot: text(formData, "slot"),
          accessNotes: text(formData, "accessNotes"),
        })
      : intent === "decline"
        ? await declineVisit(actor, visitId, text(formData, "reason"))
        : intent === "cancel"
          ? await cancelVisitAsLandlord(actor, visitId, text(formData, "reason"))
          : intent === "dispute"
            ? await disputeVisit(actor, visitId, text(formData, "reason"))
            : { ok: false as const, error: "Unknown action" };
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/landlord/listings/${text(formData, "listingId")}`);
  return { kind: "saved" };
}

/** Shortlist an agent for a free valuation visit (Brief v3.0 §4 step 2; ADR-092). */
export async function shortlistAgentAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const actor = await landlord();
  if (!actor) return { kind: "error", message: "Sign in as a Landlord" };
  const result = await shortlistAgent(actor, text(formData, "proposalId"));
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath(`/landlord/listings/${result.data.listingId}/proposals`);
  revalidatePath(`/agent/marketplace/${result.data.listingId}`);
  return { kind: "saved" };
}
