import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  EpcRating,
  LandlordPropertyKind,
  MandateStatus,
  PropertyTenure,
  ReportComparablePurpose,
  ReportConditionArea,
  ReportConditionRating,
  ReportFileKind,
  Role,
  SiteVisitStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { postcodeDistrict } from "@/lib/postcode";
import { writeAudit } from "@/services/admin/audit";
import { draftReportWithAi } from "@/services/ai/listingAssistant";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { sendAgentReportEmail } from "@/services/email/mailer";
import {
  containsAddressDetails,
  removeAddressDetails,
} from "@/services/landlord/autofill";
import type { LandlordActor, ServiceResult } from "@/services/landlord/listings";
import {
  formatPence,
  isVerifiedAgent,
  notifyProfile,
  poundsToPence,
  UNVERIFIED_AGENT_MESSAGE,
  type AgentActor,
} from "@/services/landlord/marketplace";
import { checkValuationGap } from "@/services/landlord/priceAgreement";
import {
  illustrationsForSnapshot,
  signIllustrations,
  type SignedIllustration,
  type SnapshotIllustration,
} from "@/services/landlord/reportIllustrations";
import { cleanVisitText } from "@/services/landlord/siteVisits";
import {
  createDownloadLink,
  createGrantedDownloadLink,
} from "@/services/uploads/pipeline";

/**
 * The Agent's property report (ADR-085, client change request Phase C). After
 * a completed site visit (or while holding the mandate) the Agent records the
 * facts, a room-by-room condition, a works estimate, a private valuation and
 * photos, in their own words. The live row is their working copy; Submit
 * snapshots an immutable version. Everyone else reads only submitted
 * versions:
 *
 * - the Landlord: every Agent's latest version, valuation included;
 * - investors: the mandated Agent's latest version, never the valuation
 *   (OD-40), through the projects service;
 * - other Agents: nothing.
 *
 * No free text may name the street or full postcode (OD-36): investors'
 * address visibility is the Landlord's disclosure choice, not the report's.
 */

export const MAX_PHOTOS = 40;
export const MAX_OTHER_FILES = 10;
export const MIN_DESCRIPTION = 80;
/** ADR-093: rows the editor offers for the budget and for each kind of comparable. */
export const MAX_BUDGET_ITEMS = 12;
export const MAX_COMPARABLES = 5;

const AREAS = Object.values(ReportConditionArea) as ReportConditionArea[];
const bad = (error: string, status = 400) => ({ ok: false as const, error, status });

export function reportLimits(profileId: string): LimitSpec[] {
  return [{ kind: "user", identifier: profileId, windowSeconds: 60, limit: 30 }];
}

async function withinLimit(profileId: string) {
  return consumeRateLimits("report_action", reportLimits(profileId));
}

// ── Access ───────────────────────────────────────────────────────────

type ListingContext = {
  id: string;
  title: string;
  ownerId: string;
  addressLine1: string | null;
  postcode: string | null;
  city: string | null;
  propertyKind: LandlordPropertyKind | null;
  propertyType: string | null;
};

/**
 * The listing, if this Agent may write a report on it: a completed visit, or
 * an offered or active mandate (the database guard checks the same).
 */
async function writableListing(
  agent: AgentActor,
  listingId: string,
): Promise<ListingContext | null> {
  if (!z.uuid().safeParse(listingId).success) return null;
  const [visit, mandate] = await Promise.all([
    db.siteVisit.findFirst({
      where: { listingId, agentId: agent.profileId, status: SiteVisitStatus.COMPLETED },
      select: { id: true },
    }),
    db.mandate.findFirst({
      where: {
        listingId,
        agentId: agent.profileId,
        status: { in: [MandateStatus.OFFERED, MandateStatus.ACTIVE] },
      },
      select: { id: true },
    }),
  ]);
  if (!visit && !mandate) return null;
  return db.landlordListing.findFirst({
    where: { id: listingId },
    select: {
      id: true,
      title: true,
      ownerId: true,
      addressLine1: true,
      postcode: true,
      city: true,
      propertyKind: true,
      propertyType: true,
    },
  });
}

/** Rate limit, verified Agent and report access; shared with reportIllustrations. */
export async function guard(agent: AgentActor, listingId: string) {
  if (!(await withinLimit(agent.profileId)))
    return bad("Too many actions; wait a minute", 429);
  if (!(await isVerifiedAgent(agent))) return bad(UNVERIFIED_AGENT_MESSAGE, 403);
  const listing = await writableListing(agent, listingId);
  if (!listing) return bad("Visit the property before writing a report", 403);
  return { ok: true as const, listing };
}

// ── Input ────────────────────────────────────────────────────────────

const optionalInt = (min: number, max: number) =>
  z.preprocess(
    (value) => (value === "" || value === null || value === undefined ? null : value),
    z.coerce.number().int().min(min).max(max).nullable(),
  );

const optionalText = (max: number) =>
  z
    .preprocess(
      (value) => (typeof value === "string" ? value : null),
      z
        .string()
        .max(max * 2)
        .nullable(),
    )
    .transform((value) => cleanVisitText(value, max));

const money = z
  .preprocess((value) => (value === "" || value == null ? null : value), z.unknown())
  .transform((value, ctx): bigint | null => {
    if (value === null) return null;
    const pence = poundsToPence(value);
    if (pence === null || pence > BigInt(100_000_000_000)) {
      ctx.addIssue({ code: "custom", message: "Enter amounts in pounds, e.g. 25000" });
      return z.NEVER;
    }
    return pence;
  });

const optionalBool = z.preprocess(
  (value) => (value === "yes" ? true : value === "no" ? false : null),
  z.boolean().nullable(),
);

export const reportSchema = z
  .object({
    title: optionalText(120),
    description: optionalText(5000),
    bedrooms: optionalInt(0, 50),
    bathrooms: optionalInt(0, 50),
    receptions: optionalInt(0, 50),
    floorAreaSqm: optionalInt(1, 1_000_000),
    plotAreaSqm: optionalInt(1, 100_000_000),
    tenure: z.preprocess(
      (value) => (value === "" ? null : value),
      z.enum(PropertyTenure).nullable().optional(),
    ),
    leaseYears: optionalInt(1, 999),
    epcRating: z.preprocess(
      (value) => (value === "" ? null : value),
      z.enum(EpcRating).nullable().optional(),
    ),
    councilTaxBand: z.preprocess(
      (value) => (value === "" ? null : value),
      z
        .string()
        .regex(/^[A-I]$/, "Council tax band is A to I")
        .nullable()
        .optional(),
    ),
    yearBuilt: optionalInt(1500, 2100),
    parking: optionalBool,
    garden: optionalBool,
    worksLow: money,
    worksHigh: money,
    worksNotes: optionalText(2000),
    valueNow: money,
    valueAfterWorks: money,
    // ADR-093: price to agree, and the future vision.
    proposedPrice: money.optional(),
    forecastSale: money.optional(),
    targetFinishOn: z.preprocess(
      (value) => (value === "" || value == null ? null : value),
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Target finish: pick a date")
        .refine((value) => {
          const year = Number(value.slice(0, 4));
          return year >= 2000 && year <= 2100 && !Number.isNaN(Date.parse(value));
        }, "Target finish: pick a real date")
        .nullable()
        .optional(),
    ),
    budget: z
      .array(
        z.object({
          label: optionalText(120),
          low: money,
          high: money,
        }),
      )
      .max(MAX_BUDGET_ITEMS)
      .default([])
      .transform((rows) => rows.filter((r) => r.label || r.low != null || r.high != null))
      .refine(
        (rows) =>
          rows.every(
            (r) => r.label && r.label.length >= 2 && r.low != null && r.high != null,
          ),
        "Each budget line needs a description and both amounts",
      )
      .refine(
        (rows) => rows.every((r) => r.low! <= r.high!),
        "A budget line's low amount can't be more than its high amount",
      ),
    comparables: z
      .array(
        z.object({
          purpose: z.enum(ReportComparablePurpose),
          description: optionalText(200),
          price: money,
          soldOn: z.preprocess(
            (value) => (value === "" || value == null ? null : value),
            z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/, "Comparable: pick the sale date")
              .nullable(),
          ),
          source: optionalText(120),
        }),
      )
      .max(MAX_COMPARABLES * 2)
      .default([])
      .transform((rows) =>
        rows.filter((r) => r.description || r.price != null || r.soldOn || r.source),
      )
      .refine(
        (rows) =>
          rows.every(
            (r) =>
              r.description &&
              r.description.length >= 3 &&
              r.price != null &&
              r.price >= BigInt(100),
          ),
        "Each comparable needs a short description and its price",
      )
      .refine(
        (rows) =>
          Object.values(ReportComparablePurpose).every(
            (purpose) =>
              rows.filter((r) => r.purpose === purpose).length <= MAX_COMPARABLES,
          ),
        `Up to ${MAX_COMPARABLES} comparables of each kind`,
      ),
    conditions: z
      .array(
        z.object({
          area: z.enum(ReportConditionArea),
          rating: z.preprocess(
            (value) => (value === "" ? null : value),
            z.enum(ReportConditionRating).nullable(),
          ),
          note: optionalText(300),
        }),
      )
      .max(AREAS.length)
      .default([]),
  })
  .strict()
  .refine((r) => r.worksLow == null || r.worksHigh == null || r.worksLow <= r.worksHigh, {
    message: "The low works estimate can't be more than the high one",
  })
  .refine((r) => r.leaseYears == null || r.tenure === PropertyTenure.LEASEHOLD, {
    message: "Years left on the lease only apply to leasehold",
  })
  .refine((r) => r.title == null || r.title.length >= 3, {
    message: "Give the report a title of at least 3 characters",
  });

const ADDRESS_IN_TEXT =
  "Leave the street and full postcode out of the report. Investors see the address only if the landlord allows it.";

function hasAddress(
  texts: (string | null | undefined)[],
  listing: Pick<ListingContext, "addressLine1">,
): boolean {
  return texts.some((text) =>
    containsAddressDetails(text, { addressLine1: listing.addressLine1 }),
  );
}

// ── Agent: working copy ──────────────────────────────────────────────

/** The Agent's own report (working copy), with links to their own files. */
export async function getAgentReport(agent: AgentActor, listingId: string) {
  if (!(await isVerifiedAgent(agent))) return bad(UNVERIFIED_AGENT_MESSAGE, 403);
  const listing = await writableListing(agent, listingId);
  if (!listing) return bad("Visit the property before writing a report", 403);
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId: agent.profileId } },
    include: {
      conditions: true,
      files: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
      budget: { orderBy: { position: "asc" } },
      comparables: { orderBy: [{ purpose: "asc" }, { position: "asc" }] },
    },
  });
  // ADR-093: the mandated Agent sees the Landlord's asking price.
  const mandated = await db.mandate.findFirst({
    where: { listingId, agentId: agent.profileId, status: MandateStatus.ACTIVE },
    select: { id: true, listing: { select: { askingPriceGBP: true } } },
  });
  const files = report
    ? await Promise.all(
        report.files.map(async (file) => {
          const link = await createDownloadLink(
            { profileId: agent.profileId, role: agent.role },
            file.fileId,
            { inline: file.kind === ReportFileKind.PHOTO },
          );
          return { ...file, url: link.ok ? link.url : null };
        }),
      )
    : [];
  return {
    ok: true as const,
    data: {
      listing: {
        id: listing.id,
        title: listing.title,
        city: listing.city,
        district: listing.postcode ? postcodeDistrict(listing.postcode) : null,
        propertyKind: listing.propertyKind,
        propertyType: listing.propertyType,
      },
      report: report ? { ...report, files } : null,
      missing: report ? missingForReport(report, listing.propertyKind) : ["Everything"],
      mandated: !!mandated,
      askingPriceGBP: mandated?.listing.askingPriceGBP ?? null,
    },
  };
}

async function ensureReport(agentId: string, listingId: string): Promise<string> {
  const existing = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId } },
    select: { id: true },
  });
  if (existing) return existing.id;
  const id = randomUUID();
  await db.agentPropertyReport.upsert({
    where: { listingId_agentId: { listingId, agentId } },
    create: { id, listingId, agentId },
    update: {},
  });
  const created = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId } },
    select: { id: true },
  });
  return created!.id;
}

/** Saves the working copy. Nobody else sees it until it is submitted. */
export async function saveReport(
  agent: AgentActor,
  listingId: string,
  raw: unknown,
): Promise<ServiceResult> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the report");
  const input = parsed.data;
  if (
    hasAddress(
      [
        input.title,
        input.description,
        input.worksNotes,
        ...input.conditions.map((c) => c.note),
        ...input.budget.map((b) => b.label),
      ],
      access.listing,
    )
  ) {
    return bad(ADDRESS_IN_TEXT);
  }
  // An itemised budget sets the works estimate to its totals (ADR-093).
  const itemised = input.budget.length > 0;
  const worksLow = itemised
    ? input.budget.reduce((sum, b) => sum + b.low!, BigInt(0))
    : input.worksLow;
  const worksHigh = itemised
    ? input.budget.reduce((sum, b) => sum + b.high!, BigInt(0))
    : input.worksHigh;
  const reportId = await ensureReport(agent.profileId, listingId);
  const current = await db.agentPropertyReport.findUnique({
    where: { id: reportId },
    select: { description: true, descriptionSource: true },
  });
  const descriptionChanged = (current?.description ?? null) !== input.description;
  await db.$transaction(async (tx) => {
    await tx.agentPropertyReport.update({
      where: { id: reportId },
      data: {
        title: input.title,
        description: input.description,
        descriptionSource: descriptionChanged
          ? input.description
            ? "AGENT"
            : null
          : current?.descriptionSource,
        bedrooms: input.bedrooms,
        bathrooms: input.bathrooms,
        receptions: input.receptions,
        floorAreaSqm: input.floorAreaSqm,
        plotAreaSqm: input.plotAreaSqm,
        tenure: input.tenure ?? null,
        leaseYears: input.leaseYears,
        epcRating: input.epcRating ?? null,
        councilTaxBand: input.councilTaxBand ?? null,
        yearBuilt: input.yearBuilt,
        parking: input.parking,
        garden: input.garden,
        worksLowGBP: worksLow,
        worksHighGBP: worksHigh,
        worksNotes: input.worksNotes,
        valueNowGBP: input.valueNow,
        valueAfterWorksGBP: input.valueAfterWorks,
        proposedPriceGBP: input.proposedPrice ?? null,
        forecastSaleGBP: input.forecastSale ?? null,
        targetFinishOn: input.targetFinishOn
          ? new Date(`${input.targetFinishOn}T00:00:00.000Z`)
          : null,
      },
    });
    await tx.agentReportBudgetItem.deleteMany({ where: { reportId } });
    if (itemised) {
      await tx.agentReportBudgetItem.createMany({
        data: input.budget.map((b, position) => ({
          reportId,
          position,
          label: b.label!,
          lowGBP: b.low!,
          highGBP: b.high!,
        })),
      });
    }
    await tx.agentReportComparable.deleteMany({ where: { reportId } });
    const comparables = Object.values(ReportComparablePurpose).flatMap((purpose) =>
      input.comparables
        .filter((c) => c.purpose === purpose)
        .map((c, position) => ({
          reportId,
          purpose,
          position,
          description: c.description!,
          priceGBP: c.price!,
          soldOn: c.soldOn ? new Date(`${c.soldOn}T00:00:00.000Z`) : null,
          source: c.source,
        })),
    );
    if (comparables.length > 0) {
      await tx.agentReportComparable.createMany({ data: comparables });
    }
    await tx.agentReportCondition.deleteMany({ where: { reportId } });
    const rated = input.conditions.filter((c) => c.rating !== null);
    if (rated.length > 0) {
      await tx.agentReportCondition.createMany({
        data: rated.map((c) => ({
          reportId,
          area: c.area,
          rating: c.rating!,
          note: c.note,
        })),
      });
    }
  });
  return { ok: true };
}

const fileKindSchema = z.enum(ReportFileKind);
const labelSchema = optionalText(60);

export async function attachReportFile(
  agent: AgentActor,
  listingId: string,
  fileId: string,
  rawKind: unknown,
  rawLabel: unknown,
): Promise<ServiceResult> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  const kind = fileKindSchema.safeParse(rawKind);
  if (!kind.success || !z.uuid().safeParse(fileId).success)
    return bad("Upload the file first", 404);
  const label = labelSchema.safeParse(rawLabel);
  const cleanLabel = label.success ? label.data : null;
  if (hasAddress([cleanLabel], access.listing)) return bad(ADDRESS_IN_TEXT);
  const file = await db.uploadedFile.findUnique({
    where: { id: fileId },
    select: { ownerId: true, status: true, previewable: true },
  });
  if (!file || file.ownerId !== agent.profileId || file.status !== "AVAILABLE") {
    return bad("Upload the file first", 404);
  }
  // ADR-111: an AI picture is never filed as a photo of the property.
  if ((await db.agentReportIllustration.count({ where: { afterFileId: fileId } })) > 0) {
    return bad("An illustrative picture can't be added as a photo");
  }
  if (kind.data === ReportFileKind.PHOTO && !file.previewable) {
    return bad("Photos must be JPEG, PNG or WebP images");
  }
  const reportId = await ensureReport(agent.profileId, listingId);
  const counts = await db.agentReportFile.groupBy({
    by: ["kind"],
    where: { reportId },
    _count: { _all: true },
  });
  const photos = counts.find((c) => c.kind === ReportFileKind.PHOTO)?._count._all ?? 0;
  const others = counts
    .filter((c) => c.kind !== ReportFileKind.PHOTO)
    .reduce((sum, c) => sum + c._count._all, 0);
  if (kind.data === ReportFileKind.PHOTO && photos >= MAX_PHOTOS) {
    return bad(`Up to ${MAX_PHOTOS} photos`);
  }
  if (kind.data !== ReportFileKind.PHOTO && others >= MAX_OTHER_FILES) {
    return bad(`Up to ${MAX_OTHER_FILES} plans and documents`);
  }
  await db.agentReportFile.upsert({
    where: { reportId_fileId: { reportId, fileId } },
    create: {
      reportId,
      fileId,
      kind: kind.data,
      label: cleanLabel,
      sortOrder: Math.min(photos + others, 1000),
      // The first photo becomes the cover.
      isCover: kind.data === ReportFileKind.PHOTO && photos === 0,
    },
    update: { kind: kind.data, label: cleanLabel },
  });
  return { ok: true };
}

/** Remove, relabel, make cover, or move a photo earlier/later. */
export async function updateReportFile(
  agent: AgentActor,
  listingId: string,
  fileId: string,
  intent: unknown,
  rawLabel?: unknown,
): Promise<ServiceResult> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  if (!z.uuid().safeParse(fileId).success) return bad("File not found", 404);
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId: agent.profileId } },
    select: {
      id: true,
      files: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
    },
  });
  const file = report?.files.find((f) => f.fileId === fileId);
  if (!report || !file) return bad("File not found", 404);
  const reportId = report.id;

  if (intent === "remove") {
    // ADR-111: its illustrative "after" pictures go with it.
    await db.$transaction([
      db.agentReportIllustration.deleteMany({
        where: { reportId, beforeFileId: fileId },
      }),
      db.agentReportFile.delete({ where: { reportId_fileId: { reportId, fileId } } }),
    ]);
    return { ok: true };
  }
  if (intent === "label") {
    const label = labelSchema.safeParse(rawLabel);
    const clean = label.success ? label.data : null;
    if (hasAddress([clean], access.listing)) return bad(ADDRESS_IN_TEXT);
    await db.agentReportFile.update({
      where: { reportId_fileId: { reportId, fileId } },
      data: { label: clean },
    });
    return { ok: true };
  }
  if (intent === "cover") {
    if (file.kind !== ReportFileKind.PHOTO) return bad("Only a photo can be the cover");
    await db.$transaction([
      db.agentReportFile.updateMany({
        where: { reportId, isCover: true },
        data: { isCover: false },
      }),
      db.agentReportFile.update({
        where: { reportId_fileId: { reportId, fileId } },
        data: { isCover: true },
      }),
    ]);
    return { ok: true };
  }
  if (intent === "up" || intent === "down") {
    const order = report.files.map((f) => f.fileId);
    const index = order.indexOf(fileId);
    const target = intent === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= order.length) return { ok: true };
    [order[index], order[target]] = [order[target], order[index]];
    await db.$transaction(
      order.map((id, position) =>
        db.agentReportFile.update({
          where: { reportId_fileId: { reportId, fileId: id } },
          data: { sortOrder: position },
        }),
      ),
    );
    return { ok: true };
  }
  return bad("Unknown action");
}

// ── Description ──────────────────────────────────────────────────────

type ReportFacts = {
  bedrooms: number | null;
  bathrooms: number | null;
  receptions: number | null;
  floorAreaSqm: number | null;
  plotAreaSqm: number | null;
  tenure: PropertyTenure | null;
  epcRating: EpcRating | null;
  yearBuilt: number | null;
  parking: boolean | null;
  garden: boolean | null;
  worksLowGBP: bigint | null;
  worksHighGBP: bigint | null;
  conditions: {
    area: ReportConditionArea;
    rating: ReportConditionRating;
    note: string | null;
  }[];
};

const AREA_LABEL: Record<ReportConditionArea, string> = {
  ROOF: "roof",
  STRUCTURE: "walls and structure",
  DAMP: "damp",
  WINDOWS: "windows and doors",
  ELECTRICS: "electrics",
  HEATING_PLUMBING: "heating and plumbing",
  KITCHEN: "kitchen",
  BATHROOM: "bathroom",
  EXTERIOR: "outside and grounds",
};
export const CONDITION_AREA_LABEL = AREA_LABEL;

const TENURE_LABEL: Record<PropertyTenure, string> = {
  FREEHOLD: "freehold",
  LEASEHOLD: "leasehold",
  SHARE_OF_FREEHOLD: "share of freehold",
  UNKNOWN: "",
};

/** Deterministic description from the Agent's findings (AI off or failed). */
export function reportTemplate(
  listing: Pick<ListingContext, "city" | "postcode" | "propertyKind" | "propertyType">,
  r: ReportFacts,
): string {
  const where = [
    listing.city,
    listing.postcode ? `(${postcodeDistrict(listing.postcode)})` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const type = (
    listing.propertyType ??
    (listing.propertyKind === "LAND" ? "plot of land" : "property")
  ).toLowerCase();
  const beds = r.bedrooms ? `${r.bedrooms}-bedroom ` : "";
  const facts = [
    r.floorAreaSqm ? `about ${r.floorAreaSqm.toLocaleString("en-GB")} m² inside` : "",
    r.plotAreaSqm ? `a plot of about ${r.plotAreaSqm.toLocaleString("en-GB")} m²` : "",
    r.tenure && TENURE_LABEL[r.tenure] ? TENURE_LABEL[r.tenure] : "",
    r.epcRating ? `EPC ${r.epcRating}` : "",
    r.parking ? "parking" : "",
    r.garden ? "a garden" : "",
  ].filter(Boolean);
  const poor = r.conditions.filter((c) => c.rating === "POOR" || c.rating === "URGENT");
  const good = r.conditions.filter((c) => c.rating === "GOOD");
  return [
    `A ${beds}${type}${where ? ` in ${where}` : ""}, inspected by the agent on a site visit.`,
    facts.length ? `It has ${facts.join(", ")}.` : "",
    r.bathrooms != null || r.receptions != null
      ? `There ${r.bathrooms === 1 ? "is 1 bathroom" : `are ${r.bathrooms ?? 0} bathrooms`} and ${r.receptions ?? 0} reception room${r.receptions === 1 ? "" : "s"}.`
      : "",
    poor.length
      ? `Needs attention: ${poor.map((c) => `${AREA_LABEL[c.area]} (${c.rating.toLowerCase()}${c.note ? `, ${c.note.replace(/[.\s]+$/, "")}` : ""})`).join("; ")}.`
      : "",
    good.length
      ? `In good condition: ${good.map((c) => AREA_LABEL[c.area]).join(", ")}.`
      : "",
    r.worksLowGBP != null && r.worksHighGBP != null
      ? `The agent estimates the works at ${formatPence(r.worksLowGBP)} to ${formatPence(r.worksHighGBP)}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 5000);
}

/** "Write the description for me": AI when available, otherwise the template. */
export async function writeReportDescription(
  agent: AgentActor,
  listingId: string,
): Promise<ServiceResult<{ source: "AI" | "TEMPLATE" }>> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId: agent.profileId } },
    include: { conditions: true },
  });
  if (!report) return bad("Save the facts and condition first", 409);
  const listing = access.listing;
  const template = reportTemplate(listing, report);
  const issues = report.conditions
    .filter((c) => c.rating === "POOR" || c.rating === "URGENT")
    .map(
      (c) =>
        `${AREA_LABEL[c.area]} ${c.rating.toLowerCase()}${c.note ? ` (${c.note})` : ""}`,
    );
  const ai = await draftReportWithAi(agent, {
    propertyKind: listing.propertyKind,
    propertyType: listing.propertyType ?? "",
    location: [listing.city, listing.postcode ? postcodeDistrict(listing.postcode) : ""]
      .filter(Boolean)
      .join(" "),
    condition: report.conditions
      .map((c) => `${AREA_LABEL[c.area]}: ${c.rating.toLowerCase()}`)
      .join(", "),
    defects: issues.join("; "),
    requiredWork: report.worksNotes ?? "",
    desiredOutcome: null,
    // The facts the agent recorded (no address, no valuation).
    extra: template,
  }).catch(() => null);
  const source =
    ai?.ok && ai.draft.description.trim() ? ("AI" as const) : ("TEMPLATE" as const);
  const text = removeAddressDetails(
    source === "AI" && ai?.ok ? ai.draft.description : template,
    { addressLine1: listing.addressLine1 },
  ).slice(0, 5000);
  await db.agentPropertyReport.update({
    where: { id: report.id },
    data: { description: text, descriptionSource: source },
  });
  return { ok: true, data: { source } };
}

// ── Submit ───────────────────────────────────────────────────────────

type ReportForCheck = ReportFacts & {
  title: string | null;
  description: string | null;
  files: { kind: ReportFileKind }[];
};

/** What still stops the report being submitted (shown as a checklist). */
export function missingForReport(
  report: ReportForCheck,
  kind: LandlordPropertyKind | null,
): string[] {
  const missing: string[] = [];
  const land = kind === LandlordPropertyKind.LAND;
  if (!report.title) missing.push("Title");
  if (!report.description || report.description.length < MIN_DESCRIPTION) {
    missing.push(`Description (at least ${MIN_DESCRIPTION} characters)`);
  }
  if (land) {
    if (!report.plotAreaSqm) missing.push("Plot area");
  } else {
    if (report.bedrooms == null) missing.push("Bedrooms");
    if (report.bathrooms == null) missing.push("Bathrooms");
    if (!report.floorAreaSqm) missing.push("Floor area");
  }
  if (!report.tenure) missing.push("Tenure");
  const rated = new Set(report.conditions.map((c) => c.area));
  const needed = land ? [ReportConditionArea.EXTERIOR] : AREAS;
  const unrated = needed.filter((area) => !rated.has(area));
  if (unrated.length > 0)
    missing.push(`Condition: ${unrated.map((a) => AREA_LABEL[a]).join(", ")}`);
  if (report.worksLowGBP == null || report.worksHighGBP == null)
    missing.push("Works estimate");
  const photos = report.files.filter((f) => f.kind === ReportFileKind.PHOTO).length;
  const neededPhotos = land ? 1 : 3;
  if (photos < neededPhotos)
    missing.push(`At least ${neededPhotos} photo${neededPhotos === 1 ? "" : "s"}`);
  return missing;
}

export type SnapshotComparable = {
  description: string;
  priceGBP: string;
  soldOn: string | null;
  source: string | null;
};

/** Brief §4 step 5: shown with every forecast. */
export const FORECAST_LABEL = "Forecasts are estimates, not promises.";

/** Stored JSON: money as strings (pence), files in display order. */
export type ReportSnapshot = {
  title: string;
  description: string;
  descriptionSource: string | null;
  facts: {
    bedrooms: number | null;
    bathrooms: number | null;
    receptions: number | null;
    floorAreaSqm: number | null;
    plotAreaSqm: number | null;
    tenure: PropertyTenure | null;
    leaseYears: number | null;
    epcRating: EpcRating | null;
    councilTaxBand: string | null;
    yearBuilt: number | null;
    parking: boolean | null;
    garden: boolean | null;
  };
  conditions: {
    area: ReportConditionArea;
    rating: ReportConditionRating;
    note: string | null;
  }[];
  works: { lowGBP: string | null; highGBP: string | null; notes: string | null };
  valuation: { nowGBP: string | null; afterWorksGBP: string | null };
  /** ADR-093; absent from versions submitted before it. Private, like the valuation. */
  price?: { proposedGBP: string | null };
  valuationComparables?: SnapshotComparable[];
  /** ADR-093 future vision (brief §4 step 5): investors see it. */
  futureVision?: {
    budget: { label: string; lowGBP: string; highGBP: string }[];
    targetFinishOn: string | null;
    forecastSaleGBP: string | null;
    comparables: SnapshotComparable[];
  };
  files: {
    fileId: string;
    kind: ReportFileKind;
    label: string | null;
    isCover: boolean;
  }[];
  /** ADR-111; absent from versions submitted before it. Watermarked AI pictures. */
  illustrations?: SnapshotIllustration[];
  visitedAt: string | null;
};

export async function submitReport(
  agent: AgentActor,
  listingId: string,
  now: Date = new Date(),
): Promise<ServiceResult<{ version: number }>> {
  const access = await guard(agent, listingId);
  if (!access.ok) return access;
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId: agent.profileId } },
    include: {
      conditions: true,
      files: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
    },
  });
  if (!report) return bad("Write the report first", 409);
  const [budget, comparables, illustrations] = await Promise.all([
    db.agentReportBudgetItem.findMany({
      where: { reportId: report.id },
      orderBy: { position: "asc" },
    }),
    db.agentReportComparable.findMany({
      where: { reportId: report.id },
      orderBy: [{ purpose: "asc" }, { position: "asc" }],
    }),
    illustrationsForSnapshot(report.id),
  ]);
  const missing = missingForReport(report, access.listing.propertyKind);
  if (missing.length > 0) return bad(`Still needed: ${missing.join(", ")}`);
  if (
    hasAddress(
      [
        report.title,
        report.description,
        report.worksNotes,
        ...report.conditions.map((c) => c.note),
        ...report.files.map((f) => f.label),
        ...budget.map((b) => b.label),
        ...illustrations.map((i) => i.brief),
      ],
      access.listing,
    )
  ) {
    return bad(ADDRESS_IN_TEXT);
  }
  const toComparable = (c: (typeof comparables)[number]): SnapshotComparable => ({
    description: c.description,
    priceGBP: c.priceGBP.toString(),
    soldOn: c.soldOn ? c.soldOn.toISOString().slice(0, 10) : null,
    source: c.source,
  });
  const visit = await db.siteVisit.findFirst({
    where: { listingId, agentId: agent.profileId, status: SiteVisitStatus.COMPLETED },
    orderBy: { completedAt: "desc" },
    select: { confirmedSlot: true },
  });
  const snapshot: ReportSnapshot = {
    title: report.title!,
    description: report.description!,
    descriptionSource: report.descriptionSource,
    facts: {
      bedrooms: report.bedrooms,
      bathrooms: report.bathrooms,
      receptions: report.receptions,
      floorAreaSqm: report.floorAreaSqm,
      plotAreaSqm: report.plotAreaSqm,
      tenure: report.tenure,
      leaseYears: report.leaseYears,
      epcRating: report.epcRating,
      councilTaxBand: report.councilTaxBand,
      yearBuilt: report.yearBuilt,
      parking: report.parking,
      garden: report.garden,
    },
    conditions: AREAS.flatMap((area) => {
      const c = report.conditions.find((row) => row.area === area);
      return c ? [{ area, rating: c.rating, note: c.note }] : [];
    }),
    works: {
      lowGBP: report.worksLowGBP?.toString() ?? null,
      highGBP: report.worksHighGBP?.toString() ?? null,
      notes: report.worksNotes,
    },
    valuation: {
      nowGBP: report.valueNowGBP?.toString() ?? null,
      afterWorksGBP: report.valueAfterWorksGBP?.toString() ?? null,
    },
    price: { proposedGBP: report.proposedPriceGBP?.toString() ?? null },
    valuationComparables: comparables
      .filter((c) => c.purpose === ReportComparablePurpose.VALUATION)
      .map(toComparable),
    futureVision: {
      budget: budget.map((b) => ({
        label: b.label,
        lowGBP: b.lowGBP.toString(),
        highGBP: b.highGBP.toString(),
      })),
      targetFinishOn: report.targetFinishOn
        ? report.targetFinishOn.toISOString().slice(0, 10)
        : null,
      forecastSaleGBP: report.forecastSaleGBP?.toString() ?? null,
      comparables: comparables
        .filter((c) => c.purpose === ReportComparablePurpose.FORECAST)
        .map(toComparable),
    },
    files: report.files.map((f) => ({
      fileId: f.fileId,
      kind: f.kind,
      label: f.label,
      isCover: f.isCover,
    })),
    illustrations,
    visitedAt: visit?.confirmedSlot?.toISOString() ?? null,
  };
  const version = report.version + 1;
  const done = await db.$transaction(async (tx) => {
    // Optimistic: a concurrent submit of the same version loses.
    const bumped = await tx.agentPropertyReport.updateMany({
      where: { id: report.id, version: report.version },
      data: { version, submittedAt: now },
    });
    if (bumped.count === 0) return false;
    await tx.agentPropertyReportVersion.create({
      data: { reportId: report.id, version, snapshot, submittedAt: now },
    });
    return true;
  });
  if (!done) return bad("The report changed; reload and try again", 409);
  await writeAudit({
    actorUserId: agent.legacyUserId,
    action: version === 1 ? "AGENT_REPORT_SUBMITTED" : "AGENT_REPORT_UPDATED",
    entity: "AgentPropertyReport",
    entityId: report.id,
    meta: { listingId, version },
  });
  // ADR-093: alert the Admin if the valuation is far from the asking price.
  await checkValuationGap(report.id, version, agent.legacyUserId);
  await notifyProfile(access.listing.ownerId, "report.submitted", (to) =>
    sendAgentReportEmail({
      to,
      updated: version > 1,
      listingTitle: access.listing.title,
      listingId,
    }),
  );
  return { ok: true, data: { version } };
}

// ── Readers ──────────────────────────────────────────────────────────

function parseSnapshot(value: unknown): ReportSnapshot | null {
  return value && typeof value === "object" ? (value as ReportSnapshot) : null;
}

async function agencyName(agentId: string): Promise<string> {
  const agent = await db.profile.findUnique({
    where: { id: agentId },
    select: {
      name: true,
      companyCheck: { select: { companyName: true } },
      legacyUser: {
        select: {
          agentProfiles: {
            where: { active: true },
            select: { agencyName: true },
            take: 1,
          },
        },
      },
    },
  });
  return (
    agent?.legacyUser?.agentProfiles[0]?.agencyName ??
    agent?.companyCheck?.companyName ??
    agent?.name ??
    "The agent"
  );
}

async function signedFiles(viewerId: string, files: ReportSnapshot["files"]) {
  return Promise.all(
    files.map(async (file) => {
      const link = await createGrantedDownloadLink(viewerId, file.fileId, {
        inline: file.kind === ReportFileKind.PHOTO,
      });
      return { ...file, url: link.ok ? link.url : null };
    }),
  );
}

/** Every Agent's latest submitted report on the Landlord's own listing. */
export async function listReportsForOwner(landlord: LandlordActor, listingId: string) {
  if (landlord.role !== Role.LANDLORD || !z.uuid().safeParse(listingId).success)
    return null;
  const listing = await db.landlordListing.findFirst({
    where: { id: listingId, ownerId: landlord.profileId },
    select: { id: true },
  });
  if (!listing) return null;
  const reports = await db.agentPropertyReport.findMany({
    where: { listingId, version: { gt: 0 } },
    orderBy: { submittedAt: "asc" },
    select: {
      id: true,
      agentId: true,
      version: true,
      submittedAt: true,
      versions: { orderBy: { version: "desc" }, take: 1, select: { snapshot: true } },
    },
  });
  return Promise.all(
    reports.map(async (report) => {
      const snapshot = parseSnapshot(report.versions[0]?.snapshot);
      return {
        id: report.id,
        agentId: report.agentId,
        agentName: await agencyName(report.agentId),
        version: report.version,
        submittedAt: report.submittedAt,
        snapshot,
        files: snapshot ? await signedFiles(landlord.profileId, snapshot.files) : [],
        illustrations: await signIllustrations(
          landlord.profileId,
          snapshot?.illustrations,
        ),
      };
    }),
  );
}

export type InvestorReport = Omit<
  ReportSnapshot,
  "valuation" | "files" | "price" | "valuationComparables" | "illustrations"
> & {
  /** ADR-111: watermarked "illustrative" AI pictures beside their photo. */
  illustrations: SignedIllustration[];
  agencyName: string;
  submittedAt: Date;
  version: number;
  photos: { url: string; label: string | null; isCover: boolean }[];
  floorPlans: string[];
  /** Documents (EPC, surveys): only for KYC-approved investors. */
  documents: { url: string; label: string | null }[];
  hiddenDocumentCount: number;
};

/**
 * The mandated Agent's latest submitted report for an investor who may
 * already see the project (the projects service checks that). Never the
 * valuation (OD-40); documents only after KYC approval (Q17).
 */
export async function investorReportView(
  viewerId: string,
  listingId: string,
  agentId: string,
  options: { kycApproved: boolean },
): Promise<InvestorReport | null> {
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId } },
    select: {
      version: true,
      submittedAt: true,
      versions: { orderBy: { version: "desc" }, take: 1, select: { snapshot: true } },
    },
  });
  const snapshot = parseSnapshot(report?.versions[0]?.snapshot);
  if (!report || !snapshot || !report.submittedAt) return null;
  // Never the valuation, the price to agree or the valuation's comparables (OD-40).
  const {
    valuation: _valuation,
    price: _price,
    valuationComparables: _valuationComparables,
    files,
    illustrations,
    ...rest
  } = snapshot;
  void _valuation;
  void _price;
  void _valuationComparables;
  const photos = files.filter((f) => f.kind === ReportFileKind.PHOTO);
  const plans = files.filter((f) => f.kind === ReportFileKind.FLOOR_PLAN);
  const documents = files.filter(
    (f) =>
      f.kind === ReportFileKind.EPC_CERTIFICATE || f.kind === ReportFileKind.DOCUMENT,
  );
  const signedPhotos = await signedFiles(viewerId, photos);
  const signedPlans = await signedFiles(viewerId, plans);
  const signedDocs = options.kycApproved ? await signedFiles(viewerId, documents) : [];
  return {
    ...rest,
    agencyName: await agencyName(agentId),
    submittedAt: report.submittedAt,
    version: report.version,
    photos: signedPhotos
      .filter((f) => f.url)
      .sort((a, b) => Number(b.isCover) - Number(a.isCover))
      .map((f) => ({ url: f.url!, label: f.label, isCover: f.isCover })),
    floorPlans: signedPlans.flatMap((f) => (f.url ? [f.url] : [])),
    documents: signedDocs.flatMap((f) => (f.url ? [{ url: f.url, label: f.label }] : [])),
    hiddenDocumentCount: options.kycApproved ? 0 : documents.length,
    illustrations: await signIllustrations(viewerId, illustrations),
  };
}

/** Pre-fill for the Agent's own publishing forms (their latest submitted report). */
export async function reportPrefill(agentId: string, listingId: string) {
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId } },
    select: {
      versions: { orderBy: { version: "desc" }, take: 1, select: { snapshot: true } },
    },
  });
  const snapshot = parseSnapshot(report?.versions[0]?.snapshot);
  if (!snapshot) return null;
  return {
    title: snapshot.title,
    description: snapshot.description,
    bedrooms: snapshot.facts.bedrooms,
    epcRating: snapshot.facts.epcRating,
    valueAfterWorksGBP: snapshot.valuation.afterWorksGBP,
    forecastSaleGBP: snapshot.futureVision?.forecastSaleGBP ?? null,
  };
}
