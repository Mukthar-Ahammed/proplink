import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  KycStatus,
  LandlordConditionTag,
  LandlordDesiredOutcome,
  LandlordListingFileKind,
  LandlordListingStatus,
  MandateStatus,
  LandlordPropertyKind,
  LandlordTextSource,
  Role,
  UploadStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { CONDITION_NOTE_MAX } from "@/lib/landlordListingOptions";
import { writeAudit } from "@/services/admin/audit";
import {
  containsAddressDetails,
  writeListingText,
  type AutofillAnswers,
} from "@/services/landlord/autofill";
import { normalisePostcode } from "@/services/maps/postcode";
import { lookupPostcodeForUser } from "@/services/maps/postcodeLookup";

/**
 * Landlord listings (Phase 2 Task 1, ADR-034).
 *
 * Business rules: TRD LL-1 fields; Q5 drafts, editing, AI help (Task 2),
 * genuine listings backed by valid ownership documents; journey "Complete
 * KYC → create the listing → save as draft → Admin reviews in 30-60 minutes"
 * (Q6, Task 3); TRD matrix: Admin may create on a Landlord's behalf, the
 * Landlord confirms. Withdrawal while no mandate exists is OD-22.
 *
 * Every read and write is scoped by the listing's owner (no IDOR). Listings
 * are 100% private (TRD LL-2): nothing here is exposed publicly.
 */

export type LandlordActor = {
  profileId: string;
  legacyUserId: string;
  role: Role;
  kycStatus: KycStatus;
};
export type AdminActor = { profileId: string; legacyUserId: string };

export type ServiceResult<T = void> =
  | ({ ok: true } & (T extends void ? object : { data: T }))
  | { ok: false; error: string; status: number };

/** States in which the Landlord (or, before confirmation, an Admin) may edit. */
export const EDITABLE: readonly LandlordListingStatus[] = [
  LandlordListingStatus.DRAFT,
  LandlordListingStatus.REJECTED,
  LandlordListingStatus.AWAITING_LANDLORD_CONFIRMATION,
];
/** States from which a Landlord may withdraw (OD-22; mandates block it from Task 6). */
export const WITHDRAWABLE: readonly LandlordListingStatus[] = [
  LandlordListingStatus.SUBMITTED,
  LandlordListingStatus.APPROVED,
  LandlordListingStatus.REJECTED,
];

const clean = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((value) =>
      value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "").trim(),
    )
    .pipe(z.string().max(max, `Keep it under ${max} characters`))
    .transform((value) => (value.length > 0 ? value : null));

const POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i;

const conditionTagsSchema = z
  .array(z.enum(Object.values(LandlordConditionTag) as [LandlordConditionTag]))
  .max(Object.values(LandlordConditionTag).length)
  .transform((tags) => [...new Set(tags)]);

export const listingFieldsSchema = z
  .object({
    title: z
      .string()
      .transform((v) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
      .pipe(z.string().min(3, "Give the listing a short title").max(120)),
    addressLine1: clean(200).optional(),
    city: clean(100).optional(),
    postcode: z
      .string()
      .max(20)
      .transform((v) => v.trim().toUpperCase())
      .refine((v) => v === "" || POSTCODE.test(v), "Enter a valid UK postcode")
      .transform((v) => (v ? v : null))
      .optional(),
    propertyKind: z
      .enum([LandlordPropertyKind.PROPERTY, LandlordPropertyKind.LAND])
      .nullish(),
    propertyType: clean(60).optional(),
    description: clean(5000).optional(),
    defects: clean(3000).optional(),
    requiredWork: clean(3000).optional(),
    landAreaSqm: z.coerce
      .number()
      .int("Use whole square metres")
      .min(1)
      .max(100_000_000)
      .nullish(),
    desiredOutcome: z
      .enum([LandlordDesiredOutcome.REFURBISHMENT, LandlordDesiredOutcome.DEVELOPMENT_JV])
      .nullish(),
    conditionTags: conditionTagsSchema.optional(),
    conditionNote: clean(CONDITION_NOTE_MAX).optional(),
  })
  .strict();

export type ListingFields = z.infer<typeof listingFieldsSchema>;

/**
 * The short create form (ADR-083): postcode, street, kind, quick condition
 * answers and outcome. The title and listing text are written by the server.
 */
export const quickListingSchema = z
  .object({
    postcode: z
      .string()
      .max(20)
      .transform((v) => v.trim().toUpperCase())
      .refine((v) => POSTCODE.test(v), "Enter a valid UK postcode"),
    addressLine1: z
      .string()
      .max(400)
      .transform((v) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
      .pipe(z.string().min(3, "Enter the house number and street").max(200)),
    city: clean(100).optional(),
    propertyKind: z.enum(
      [LandlordPropertyKind.PROPERTY, LandlordPropertyKind.LAND],
      "Choose property or land",
    ),
    propertyType: clean(60).optional(),
    conditionTags: conditionTagsSchema.default([]),
    conditionNote: clean(CONDITION_NOTE_MAX).optional(),
    desiredOutcome: z.enum(
      [LandlordDesiredOutcome.REFURBISHMENT, LandlordDesiredOutcome.DEVELOPMENT_JV],
      "Choose what you'd like to happen",
    ),
    landAreaSqm: z.coerce
      .number()
      .int("Use whole square metres")
      .min(1)
      .max(100_000_000)
      .nullish(),
  })
  .strict();

const ADDRESS_IN_TEXT =
  "Leave the street and full postcode out of the text. Agents only get the address once you accept their visit.";

/** Fields agents read before acceptance must not carry the address (OD-36). */
function addressInFreeText(
  fields: Partial<
    Record<
      "title" | "description" | "defects" | "requiredWork" | "conditionNote",
      string | null
    >
  >,
  addressLine1: string | null,
): boolean {
  return Object.values(fields).some((value) =>
    containsAddressDetails(value, { addressLine1 }),
  );
}

type ResolvedLocation = {
  postcode: string | null;
  city: string | null;
  adminDistrict: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  postcodeCheckedAt: Date | null;
};

/**
 * Server-side postcode lookup (ADR-083). Location fields are always filled
 * here, never from the browser. A lookup outage never blocks the Landlord:
 * the postcode is kept and the town is typed by hand.
 */
async function resolveLocation(
  profileId: string,
  postcode: string | null | undefined,
  city: string | null | undefined,
): Promise<ServiceResult<ResolvedLocation>> {
  const empty = {
    adminDistrict: null,
    region: null,
    latitude: null,
    longitude: null,
    postcodeCheckedAt: null,
  };
  if (!postcode)
    return { ok: true, data: { postcode: null, city: city ?? null, ...empty } };
  const result = await lookupPostcodeForUser(profileId, postcode);
  switch (result.status) {
    case "invalid":
      return bad("Enter a valid UK postcode");
    case "rate_limited":
      return bad("Too many postcode lookups. Wait a minute and try again.", 429);
    case "not_found":
      return bad("We couldn't find that postcode. Check it and try again.");
    case "unavailable":
      return {
        ok: true,
        data: { postcode: normalisePostcode(postcode), city: city ?? null, ...empty },
      };
    case "found":
      return {
        ok: true,
        data: {
          postcode: result.location.postcode,
          city: city ?? result.location.adminDistrict,
          adminDistrict: result.location.adminDistrict,
          region: result.location.region,
          latitude: result.location.latitude,
          longitude: result.location.longitude,
          postcodeCheckedAt: new Date(),
        },
      };
  }
}

function bad(error: string, status = 400) {
  return { ok: false as const, error, status };
}

function parseFields(raw: unknown) {
  const parsed = listingFieldsSchema.safeParse(raw);
  return parsed.success
    ? { ok: true as const, data: parsed.data }
    : bad(parsed.error.issues[0]?.message ?? "Check the form");
}

// ── Landlord: create, edit, files ─────────────────────────────────────────

/**
 * The short form (ADR-083): the server looks up the postcode, writes the
 * title and listing text, and saves a private draft for the Landlord to check.
 */
export async function createDraft(
  actor: LandlordActor,
  raw: unknown,
): Promise<ServiceResult<{ id: string }>> {
  if (actor.role !== Role.LANDLORD) return bad("Only Landlords create listings", 403);
  const parsed = quickListingSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the form");
  const answers = parsed.data;
  if (addressInFreeText({ conditionNote: answers.conditionNote }, answers.addressLine1)) {
    return bad(ADDRESS_IN_TEXT);
  }
  const location = await resolveLocation(actor.profileId, answers.postcode, answers.city);
  if (!location.ok) return location;
  if (!location.data.city) {
    return bad("Enter the town or city (we couldn't look up the postcode just now)");
  }

  const text = await writeListingText(
    actor,
    toAutofill({ ...answers, ...location.data }),
  );
  const id = randomUUID();
  await db.landlordListing.create({
    data: {
      id,
      ownerId: actor.profileId,
      createdBy: actor.profileId,
      addressLine1: answers.addressLine1,
      propertyKind: answers.propertyKind,
      propertyType: answers.propertyType ?? null,
      conditionTags: answers.conditionTags,
      conditionNote: answers.conditionNote ?? null,
      desiredOutcome: answers.desiredOutcome,
      landAreaSqm: answers.landAreaSqm ?? null,
      ...location.data,
      ...text,
    },
  });
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "LANDLORD_LISTING_CREATED",
    entity: "LandlordListing",
    entityId: id,
    meta: {
      textSource: text.textSource,
      postcodeChecked: !!location.data.postcodeCheckedAt,
    },
  });
  return { ok: true, data: { id } };
}

function toAutofill(listing: {
  propertyKind: LandlordPropertyKind | null;
  propertyType?: string | null;
  conditionTags: LandlordConditionTag[];
  conditionNote?: string | null;
  desiredOutcome: LandlordDesiredOutcome | null;
  landAreaSqm?: number | null;
  city: string | null;
  postcode: string | null;
  addressLine1: string | null;
}): AutofillAnswers {
  return {
    propertyKind: listing.propertyKind,
    propertyType: listing.propertyType ?? null,
    conditionTags: listing.conditionTags,
    conditionNote: listing.conditionNote ?? null,
    desiredOutcome: listing.desiredOutcome,
    landAreaSqm: listing.landAreaSqm ?? null,
    town: listing.city,
    postcode: listing.postcode,
    addressLine1: listing.addressLine1,
  };
}

/**
 * "Rewrite it for me": replaces the title and listing text with a fresh draft
 * from the saved answers. Only the owner, only while editable.
 */
export async function regenerateOwnListingText(
  actor: LandlordActor,
  id: string,
): Promise<ServiceResult> {
  if (actor.role !== Role.LANDLORD) return bad("Only Landlords edit listings", 403);
  const listing = await getOwnListing(actor.profileId, id);
  if (!listing) return bad("Listing not found", 404);
  if (!EDITABLE.includes(listing.status))
    return bad("This listing can't be edited now", 409);
  const text = await writeListingText(actor, toAutofill(listing));
  const result = await db.landlordListing.updateMany({
    where: { id, ownerId: actor.profileId, status: listing.status },
    data: text,
  });
  if (result.count === 0) return bad("This listing changed; reload and try again", 409);
  return { ok: true };
}

/**
 * Titles only, for chat thread lists (Phase 3, ADR-043). Callers show them
 * only to that thread's participants (the Landlord, or an Agent who sent a
 * proposal), who may already see the title.
 */
/**
 * How many listings a Landlord has submitted (anything past draft and
 * Admin-created-awaiting-confirmation). A count only: the profile track
 * record (Phase 5 Task 5, ADR-055) needs no listing data.
 */
export async function countSubmittedListings(ownerId: string): Promise<number> {
  return db.landlordListing.count({
    where: {
      ownerId,
      status: {
        notIn: [
          LandlordListingStatus.DRAFT,
          LandlordListingStatus.AWAITING_LANDLORD_CONFIRMATION,
        ],
      },
    },
  });
}

export async function listingTitles(ids: string[]): Promise<Map<string, string>> {
  const valid = ids.filter((id) => z.uuid().safeParse(id).success);
  if (valid.length === 0) return new Map();
  const rows = await db.landlordListing.findMany({
    where: { id: { in: valid } },
    select: { id: true, title: true },
  });
  return new Map(rows.map((row) => [row.id, row.title]));
}

/** The Landlord's own listing, or nothing (same answer for "not yours"). */
export async function getOwnListing(ownerId: string, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  return db.landlordListing.findFirst({
    where: { id, ownerId },
    include: { files: { orderBy: { createdAt: "asc" } } },
  });
}

export async function listOwnListings(ownerId: string) {
  return db.landlordListing.findMany({
    where: { ownerId },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      status: true,
      city: true,
      submittedAt: true,
      updatedAt: true,
      rejectionReason: true,
      createdBy: true,
    },
  });
}

export async function updateOwnListing(
  actor: LandlordActor,
  id: string,
  raw: unknown,
): Promise<ServiceResult> {
  const fields = parseFields(raw);
  if (!fields.ok) return fields;
  const current = await getOwnListing(actor.profileId, id);
  if (!current || !EDITABLE.includes(current.status)) {
    return bad("This listing can't be edited now", 409);
  }
  const data = fields.data;
  const addressLine1 =
    data.addressLine1 !== undefined ? data.addressLine1 : current.addressLine1;
  if (
    addressInFreeText(
      {
        title: data.title,
        description: data.description,
        defects: data.defects,
        requiredWork: data.requiredWork,
        conditionNote: data.conditionNote,
      },
      addressLine1,
    )
  ) {
    return bad(ADDRESS_IN_TEXT);
  }

  // Location fields come only from the server-side lookup (ADR-083). An
  // unchanged, already-checked postcode is not looked up again.
  let location: Partial<ResolvedLocation> = {};
  if (data.postcode !== undefined) {
    const unchanged =
      data.postcode !== null &&
      current.postcodeCheckedAt !== null &&
      current.postcode === normalisePostcode(data.postcode);
    if (unchanged) {
      location = { postcode: current.postcode };
    } else {
      const resolved = await resolveLocation(actor.profileId, data.postcode, data.city);
      if (!resolved.ok) return resolved;
      location = resolved.data;
    }
  }

  // Any change to the written text means the Landlord now owns it.
  const textChanged =
    current.textSource !== null &&
    current.textSource !== LandlordTextSource.LANDLORD &&
    (["title", "description", "defects", "requiredWork"] as const).some(
      (key) => data[key] !== undefined && (data[key] ?? null) !== (current[key] ?? null),
    );

  const result = await db.landlordListing.updateMany({
    where: { id, ownerId: actor.profileId, status: current.status },
    data: {
      ...data,
      ...location,
      ...(textChanged ? { textSource: LandlordTextSource.LANDLORD } : {}),
    },
  });
  if (result.count === 0) return bad("This listing changed; reload and try again", 409);
  return { ok: true };
}

export async function attachFile(
  actor: { profileId: string },
  listingId: string,
  fileId: string,
  kind: LandlordListingFileKind,
  scope: { ownerId?: string } = {},
): Promise<ServiceResult> {
  if (!z.uuid().safeParse(fileId).success || !z.uuid().safeParse(listingId).success) {
    return bad("File not found", 404);
  }
  if (!Object.values(LandlordListingFileKind).includes(kind))
    return bad("Unknown file kind");
  const listing = await db.landlordListing.findFirst({
    where: { id: listingId, ...(scope.ownerId ? { ownerId: scope.ownerId } : {}) },
    select: { status: true, ownerId: true, createdBy: true },
  });
  if (!listing) return bad("Listing not found", 404);
  if (!EDITABLE.includes(listing.status))
    return bad("This listing can't be edited now", 409);
  const file = await db.uploadedFile.findUnique({
    where: { id: fileId },
    select: { ownerId: true, status: true, previewable: true },
  });
  if (
    !file ||
    file.ownerId !== actor.profileId ||
    file.status !== UploadStatus.AVAILABLE ||
    ![listing.ownerId, listing.createdBy].includes(file.ownerId)
  ) {
    return bad("Upload the file first", 404);
  }
  if (kind === LandlordListingFileKind.PHOTO && !file.previewable) {
    return bad("Photos must be JPEG, PNG or WebP images");
  }
  await db.landlordListingFile.upsert({
    where: { listingId_fileId: { listingId, fileId } },
    create: { listingId, fileId, kind },
    update: { kind },
  });
  return { ok: true };
}

export async function detachOwnFile(
  actor: LandlordActor,
  listingId: string,
  fileId: string,
): Promise<ServiceResult> {
  const listing = await getOwnListing(actor.profileId, listingId);
  if (!listing) return bad("Listing not found", 404);
  if (!EDITABLE.includes(listing.status))
    return bad("This listing can't be edited now", 409);
  await db.landlordListingFile.deleteMany({ where: { listingId, fileId } });
  return { ok: true };
}

/** What is still needed before submission (shown to the Landlord as a checklist). */
export function missingForSubmission(
  listing: {
    title: string;
    addressLine1: string | null;
    city: string | null;
    postcode: string | null;
    propertyKind: LandlordPropertyKind | null;
    description: string | null;
    requiredWork: string | null;
    desiredOutcome: LandlordDesiredOutcome | null;
    conditionTags?: LandlordConditionTag[];
    conditionNote?: string | null;
  },
  files: { kind: LandlordListingFileKind }[],
): string[] {
  // ADR-083: the Landlord gives the basics; measurements, photos and the
  // detailed condition come from the Agent after a site visit.
  const missing: string[] = [];
  if (!listing.addressLine1 || !listing.city || !listing.postcode)
    missing.push("Full address");
  if (!listing.propertyKind) missing.push("Property or land");
  if (!listing.description) missing.push("Description");
  if (
    (listing.conditionTags ?? []).length === 0 &&
    !listing.conditionNote &&
    !listing.requiredWork
  ) {
    missing.push("What needs doing");
  }
  if (!listing.desiredOutcome) missing.push("Desired outcome");
  if (!files.some((f) => f.kind === LandlordListingFileKind.OWNERSHIP_DOCUMENT)) {
    missing.push("Ownership document (title deeds or Land Registry title)");
  }
  return missing;
}

export const KYC_REQUIRED_MESSAGE =
  "Verify your identity before submitting a listing. It only takes a few minutes.";

/**
 * Sends the listing to the Admin review queue. Requires approved KYC
 * (journey: "Complete KYC") and a complete listing with an ownership
 * document (Q5). For an Admin-created listing this is the Landlord's
 * confirmation (TRD matrix).
 */
export const CONFIRM_DETAILS_MESSAGE =
  "Tick the box to confirm the details are accurate before submitting.";

export async function submitOwnListing(
  actor: LandlordActor,
  id: string,
  options: { detailsConfirmed: boolean },
): Promise<ServiceResult> {
  if (actor.kycStatus !== KycStatus.APPROVED) return bad(KYC_REQUIRED_MESSAGE, 403);
  // ADR-083: the text may be written for them, so the Landlord confirms it.
  if (options.detailsConfirmed !== true) return bad(CONFIRM_DETAILS_MESSAGE);
  const listing = await getOwnListing(actor.profileId, id);
  if (!listing) return bad("Listing not found", 404);
  if (!EDITABLE.includes(listing.status))
    return bad("This listing is already submitted", 409);
  const missing = missingForSubmission(listing, listing.files);
  if (missing.length > 0) return bad(`Still needed: ${missing.join(", ")}`);

  const wasOnBehalf =
    listing.status === LandlordListingStatus.AWAITING_LANDLORD_CONFIRMATION;
  const now = new Date();
  const result = await db.landlordListing.updateMany({
    where: { id, ownerId: actor.profileId, status: listing.status },
    data: {
      status: LandlordListingStatus.SUBMITTED,
      submittedAt: now,
      detailsConfirmedAt: now,
      rejectionReason: null,
    },
  });
  if (result.count === 0) return bad("This listing changed; reload and try again", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: wasOnBehalf ? "LANDLORD_LISTING_CONFIRMED" : "LANDLORD_LISTING_SUBMITTED",
    entity: "LandlordListing",
    entityId: id,
    meta: { resubmission: listing.status === LandlordListingStatus.REJECTED },
  });
  return { ok: true };
}

/** OD-22: withdraw while no mandate exists. History is kept; no hard delete. */
export async function withdrawOwnListing(
  actor: LandlordActor,
  id: string,
): Promise<ServiceResult> {
  const result = await db.landlordListing.updateMany({
    where: {
      id,
      ownerId: actor.profileId,
      status: { in: [...WITHDRAWABLE] },
      // OD-22: never while a mandate is offered or active (also a database trigger).
      mandates: {
        none: { status: { in: [MandateStatus.OFFERED, MandateStatus.ACTIVE] } },
      },
    },
    data: { status: LandlordListingStatus.WITHDRAWN, withdrawnAt: new Date() },
  });
  if (result.count === 0) return bad("This listing can't be withdrawn now", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "LANDLORD_LISTING_WITHDRAWN",
    entity: "LandlordListing",
    entityId: id,
  });
  // ADR-084: open site visits end with the listing (address access ends too).
  const { cancelOpenVisits } = await import("@/services/landlord/siteVisits");
  await cancelOpenVisits(id, {
    actorId: actor.profileId,
    reason: "The landlord withdrew the listing.",
  });
  return { ok: true };
}

/** Drafts that were never submitted may be deleted by the Landlord who wrote them. */
export async function deleteOwnDraft(
  actor: LandlordActor,
  id: string,
): Promise<ServiceResult> {
  const result = await db.landlordListing.deleteMany({
    where: {
      id,
      ownerId: actor.profileId,
      createdBy: actor.profileId,
      status: LandlordListingStatus.DRAFT,
      submittedAt: null,
    },
  });
  if (result.count === 0) return bad("Only unsubmitted drafts can be deleted", 409);
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "LANDLORD_LISTING_DRAFT_DELETED",
    entity: "LandlordListing",
    entityId: id,
  });
  return { ok: true };
}

// ── Admin on a Landlord's behalf (TRD matrix) ─────────────────────────────

const onBehalfSchema = z
  .object({ landlordEmail: z.email().max(320), fields: z.unknown() })
  .strict();

/**
 * Admin creates a listing owned by a Landlord. It waits for the Landlord's
 * confirmation (their own submission, which also requires their KYC).
 */
export async function createOnBehalf(
  actor: AdminActor,
  raw: unknown,
): Promise<ServiceResult<{ id: string }>> {
  const parsed = onBehalfSchema.safeParse(raw);
  if (!parsed.success) return bad("Enter the Landlord's email");
  const fields = parseFields(parsed.data.fields);
  if (!fields.ok) return fields;
  if (addressInFreeText(fields.data, fields.data.addressLine1 ?? null)) {
    return bad(ADDRESS_IN_TEXT);
  }
  const landlord = await db.profile.findFirst({
    where: {
      role: Role.LANDLORD,
      active: true,
      legacyUser: { email: parsed.data.landlordEmail.trim().toLowerCase() },
    },
    select: { id: true },
  });
  if (!landlord) return bad("No active Landlord account has that email", 404);
  const id = randomUUID();
  await db.landlordListing.create({
    data: {
      id,
      ownerId: landlord.id,
      createdBy: actor.profileId,
      status: LandlordListingStatus.AWAITING_LANDLORD_CONFIRMATION,
      ...fields.data,
    },
  });
  await writeAudit({
    actorUserId: actor.legacyUserId,
    action: "LANDLORD_LISTING_CREATED_ON_BEHALF",
    entity: "LandlordListing",
    entityId: id,
    meta: { landlordProfileId: landlord.id },
  });
  return { ok: true, data: { id } };
}
