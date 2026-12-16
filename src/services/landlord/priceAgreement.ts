import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import { MandateStatus, RicsValuationResponse, Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { sendPriceAgreedEmail } from "@/services/email/mailer";
import type { LandlordActor, ServiceResult } from "@/services/landlord/listings";
import { notifyProfile, poundsToPence } from "@/services/landlord/marketplace";
import type { ReportSnapshot } from "@/services/landlord/propertyReports";
import { getPlatformSettings } from "@/services/scoring/platformSettings";

/**
 * Developer Brief v3.0 §4 steps 3 and 4 (ADR-093).
 *
 * - The Landlord gives an asking price. Competing Agents never see it, so
 *   their valuations stay their own; the mandated Agent does.
 * - When a submitted report's valuation and the asking price differ by more
 *   than the Admin threshold (default 10%, measured against the asking
 *   price, as in the brief's £200,000 / £160,000 = 20% example), the Admin
 *   queue gets an alert and the Landlord is offered an independent RICS
 *   valuation. The offer and the answer are recorded only; nothing is paid
 *   in the app.
 * - The Landlord must agree the mandated Agent's proposed price before the
 *   Agent can publish. The agreement is stored with the time and the report
 *   version it was read from, and never changes. The agreed price becomes
 *   the fixed purchase price investors see.
 */

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });
const BASIS = BigInt(10_000);

export type PriceActor = { profileId: string; legacyUserId: string };

// ── The gap rule ─────────────────────────────────────────────────────

/** Gap between the valuation and the asking price, in hundredths of a percent of the asking price. */
export function gapBasisPoints(askingGBP: bigint, valuationGBP: bigint): number {
  if (askingGBP <= BigInt(0)) return 0;
  const diff =
    askingGBP > valuationGBP ? askingGBP - valuationGBP : valuationGBP - askingGBP;
  // Round half up, in integers.
  return Number((diff * BASIS * BigInt(2) + askingGBP) / (askingGBP * BigInt(2)));
}

/** Brief §4 step 4: "differ by more than" the threshold. */
export function gapExceeds(gap: number, thresholdBasisPoints: number): boolean {
  return gap > thresholdBasisPoints;
}

function parseSnapshot(value: unknown): ReportSnapshot | null {
  return value && typeof value === "object" ? (value as ReportSnapshot) : null;
}

function snapshotValuation(snapshot: ReportSnapshot | null): bigint | null {
  const raw = snapshot?.valuation?.nowGBP;
  return raw ? BigInt(raw) : null;
}

/**
 * Raise an alert for this report version if its valuation and the listing's
 * asking price differ by more than the threshold. Idempotent: one alert per
 * report version and asking price. Returns whether an alert exists now.
 */
export async function checkValuationGap(
  reportId: string,
  version: number,
  /** The user whose action triggered the check, for the audit log. */
  actorLegacyUserId: string,
): Promise<boolean> {
  const row = await db.agentPropertyReportVersion.findUnique({
    where: { reportId_version: { reportId, version } },
    select: {
      snapshot: true,
      report: {
        select: { listingId: true, listing: { select: { askingPriceGBP: true } } },
      },
    },
  });
  const asking = row?.report.listing.askingPriceGBP ?? null;
  const valuation = snapshotValuation(parseSnapshot(row?.snapshot));
  if (!row || asking === null || valuation === null) return false;
  const { settings } = await getPlatformSettings();
  const threshold = settings.valuationGapBasisPoints;
  const gap = gapBasisPoints(asking, valuation);
  if (!gapExceeds(gap, threshold)) return false;
  try {
    await db.valuationGapAlert.create({
      data: {
        id: randomUUID(),
        listingId: row.report.listingId,
        reportId,
        reportVersion: version,
        askingPriceGBP: asking,
        valuationGBP: valuation,
        gapBasisPoints: gap,
        thresholdBasisPoints: threshold,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return true;
    }
    throw error;
  }
  await writeAudit({
    actorUserId: actorLegacyUserId,
    action: "VALUATION_GAP_ALERT",
    entity: "LandlordListing",
    entityId: row.report.listingId,
    meta: { reportId, version, gapBasisPoints: gap, thresholdBasisPoints: threshold },
  });
  return true;
}

/** Check every Agent's latest submitted report on the listing (after the asking price changes). */
async function checkListing(listingId: string, actorLegacyUserId: string) {
  const reports = await db.agentPropertyReport.findMany({
    where: { listingId, version: { gt: 0 } },
    select: { id: true, version: true },
  });
  for (const report of reports) {
    await checkValuationGap(report.id, report.version, actorLegacyUserId);
  }
}

// ── Landlord: asking price ───────────────────────────────────────────

const askingSchema = z.unknown().transform((raw, ctx): bigint | null => {
  if (raw === "" || raw === null || raw === undefined) return null;
  const pence = poundsToPence(raw);
  if (pence === null || pence < BigInt(100) || pence > BigInt(100_000_000_000)) {
    ctx.addIssue({
      code: "custom",
      message: "Enter the asking price in pounds, e.g. 200000",
    });
    return z.NEVER;
  }
  return pence;
});

export async function setAskingPrice(
  landlord: LandlordActor,
  listingId: string,
  raw: unknown,
): Promise<ServiceResult> {
  if (landlord.role !== Role.LANDLORD)
    return bad("Only the landlord sets the price", 403);
  if (!z.uuid().safeParse(listingId).success) return bad("Listing not found", 404);
  const parsed = askingSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the price");
  const listing = await db.landlordListing.findFirst({
    where: { id: listingId, ownerId: landlord.profileId },
    select: {
      id: true,
      askingPriceGBP: true,
      priceAgreements: { select: { id: true }, take: 1 },
    },
  });
  if (!listing) return bad("Listing not found", 404);
  if (listing.priceAgreements.length > 0) {
    return bad("You have already agreed a price with your agent", 409);
  }
  await db.landlordListing.update({
    where: { id: listingId },
    data: { askingPriceGBP: parsed.data },
  });
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "LISTING_ASKING_PRICE_SET",
    entity: "LandlordListing",
    entityId: listingId,
    meta: {
      from: listing.askingPriceGBP?.toString() ?? null,
      to: parsed.data?.toString() ?? null,
    },
  });
  if (parsed.data !== null) await checkListing(listingId, landlord.legacyUserId);
  return { ok: true };
}

// ── Price agreement ──────────────────────────────────────────────────

type PricingState = {
  mandateId: string;
  agentId: string;
  reportId: string;
  version: number;
  snapshot: ReportSnapshot;
};

/** The listing's active mandate and that Agent's latest submitted report. */
async function activePricing(listingId: string): Promise<PricingState | null> {
  const mandate = await db.mandate.findFirst({
    where: { listingId, status: MandateStatus.ACTIVE },
    select: { id: true, agentId: true },
  });
  if (!mandate) return null;
  const report = await db.agentPropertyReport.findUnique({
    where: { listingId_agentId: { listingId, agentId: mandate.agentId } },
    select: {
      id: true,
      version: true,
      versions: { orderBy: { version: "desc" }, take: 1, select: { snapshot: true } },
    },
  });
  const snapshot = parseSnapshot(report?.versions[0]?.snapshot);
  if (!report || report.version === 0 || !snapshot) return null;
  return {
    mandateId: mandate.id,
    agentId: mandate.agentId,
    reportId: report.id,
    version: report.version,
    snapshot,
  };
}

/** What the mandated Agent's report still needs before the Landlord can agree a price. */
export function missingForPriceAgreement(snapshot: ReportSnapshot): string[] {
  const missing: string[] = [];
  if (!snapshot.valuation?.nowGBP) missing.push("Valuation today");
  if (!snapshot.price?.proposedGBP) missing.push("Price to agree with the landlord");
  if (!snapshot.valuationComparables || snapshot.valuationComparables.length === 0) {
    missing.push("At least one comparable sale for the valuation");
  }
  return missing;
}

/** What the mandated Agent's report still needs before it can be published (brief §4 step 5). */
export function missingForPublishing(snapshot: ReportSnapshot): string[] {
  const vision = snapshot.futureVision;
  const missing: string[] = [];
  if (!vision || vision.budget.length === 0) missing.push("Itemised budget");
  if (!vision?.targetFinishOn) missing.push("Target finish date");
  if (!vision?.forecastSaleGBP) missing.push("Forecast sale value");
  if (!vision || vision.comparables.length === 0) {
    missing.push("At least one comparable sale for the forecast");
  }
  return missing;
}

export type PriceAgreementView = {
  askingPriceGBP: bigint | null;
  canChangeAskingPrice: boolean;
  /** Null when there is no active mandate with a submitted report. */
  proposal: {
    mandateId: string;
    reportVersion: number;
    proposedGBP: bigint | null;
    valuationGBP: bigint | null;
    missing: string[];
  } | null;
  agreement: {
    priceGBP: bigint;
    reportVersion: number;
    agreedAt: Date;
    /** False when the Agent's latest report proposes a different price. */
    current: boolean;
  } | null;
  gap: {
    id: string;
    gapBasisPoints: number;
    askingPriceGBP: bigint;
    valuationGBP: bigint;
    ricsResponse: RicsValuationResponse | null;
  } | null;
};

/** The Landlord's own view of the price: asking price, the Agent's proposal, the agreement and any gap alert. */
export async function priceViewForOwner(
  landlord: LandlordActor,
  listingId: string,
): Promise<PriceAgreementView | null> {
  if (landlord.role !== Role.LANDLORD || !z.uuid().safeParse(listingId).success)
    return null;
  const listing = await db.landlordListing.findFirst({
    where: { id: listingId, ownerId: landlord.profileId },
    select: { askingPriceGBP: true },
  });
  if (!listing) return null;
  const [pricing, agreement, gap] = await Promise.all([
    activePricing(listingId),
    latestAgreement(listingId),
    db.valuationGapAlert.findFirst({
      where: { listingId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        gapBasisPoints: true,
        askingPriceGBP: true,
        valuationGBP: true,
        ricsResponse: true,
      },
    }),
  ]);
  const proposed = pricing?.snapshot.price?.proposedGBP
    ? BigInt(pricing.snapshot.price.proposedGBP)
    : null;
  return {
    askingPriceGBP: listing.askingPriceGBP,
    canChangeAskingPrice: agreement === null,
    proposal: pricing
      ? {
          mandateId: pricing.mandateId,
          reportVersion: pricing.version,
          proposedGBP: proposed,
          valuationGBP: snapshotValuation(pricing.snapshot),
          missing: missingForPriceAgreement(pricing.snapshot),
        }
      : null,
    agreement: agreement
      ? {
          priceGBP: agreement.priceGBP,
          reportVersion: agreement.reportVersion,
          agreedAt: agreement.agreedAt,
          current:
            !!pricing &&
            agreement.mandateId === pricing.mandateId &&
            proposed === agreement.priceGBP,
        }
      : null,
    gap,
  };
}

async function latestAgreement(listingId: string) {
  return db.listingPriceAgreement.findFirst({
    where: { listingId },
    orderBy: { agreedAt: "desc" },
    select: {
      mandateId: true,
      priceGBP: true,
      reportVersion: true,
      agreedAt: true,
    },
  });
}

/**
 * The Landlord agrees the price in the mandated Agent's latest report. The
 * client sends the version and price it showed, so a report resubmitted in
 * the meantime is never agreed by accident.
 */
export async function agreePrice(
  landlord: LandlordActor,
  listingId: string,
  raw: { reportVersion: unknown; priceGBP: unknown },
  now: Date = new Date(),
): Promise<ServiceResult<{ agreementId: string }>> {
  if (landlord.role !== Role.LANDLORD)
    return bad("Only the landlord agrees the price", 403);
  if (!z.uuid().safeParse(listingId).success) return bad("Listing not found", 404);
  const shown = z
    .object({
      reportVersion: z.coerce.number().int().min(1),
      priceGBP: z.coerce.bigint().min(BigInt(100)),
    })
    .safeParse(raw);
  if (!shown.success) return bad("Reload the page and try again", 409);
  const listing = await db.landlordListing.findFirst({
    where: { id: listingId, ownerId: landlord.profileId },
    select: { id: true, title: true, askingPriceGBP: true },
  });
  if (!listing) return bad("Listing not found", 404);
  const pricing = await activePricing(listingId);
  if (!pricing) return bad("Your agent hasn't sent a report with a price yet", 409);
  const missing = missingForPriceAgreement(pricing.snapshot);
  if (missing.length > 0) {
    return bad(`Your agent's report still needs: ${missing.join(", ")}`, 409);
  }
  const proposed = BigInt(pricing.snapshot.price!.proposedGBP!);
  if (pricing.version !== shown.data.reportVersion || proposed !== shown.data.priceGBP) {
    return bad("Your agent updated the report; check the new price", 409);
  }
  const id = randomUUID();
  try {
    await db.listingPriceAgreement.create({
      data: {
        id,
        listingId,
        mandateId: pricing.mandateId,
        reportId: pricing.reportId,
        reportVersion: pricing.version,
        priceGBP: proposed,
        askingPriceGBP: listing.askingPriceGBP,
        valuationGBP: snapshotValuation(pricing.snapshot),
        agreedBy: landlord.profileId,
        agreedAt: now,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return bad("You have already agreed this price", 409);
    }
    throw error;
  }
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "LISTING_PRICE_AGREED",
    entity: "LandlordListing",
    entityId: listingId,
    meta: {
      agreementId: id,
      mandateId: pricing.mandateId,
      reportVersion: pricing.version,
      priceGBP: proposed.toString(),
    },
  });
  await notifyProfile(pricing.agentId, "price.agreed", (to) =>
    sendPriceAgreedEmail({ to, listingTitle: listing.title, priceGBP: proposed }),
  );
  return { ok: true, data: { agreementId: id } };
}

/**
 * Publishing gate (projects service): the Landlord agreed the price this
 * mandate's Agent proposes in their latest report, and that report carries
 * the future vision. Returns the agreed price, which becomes the fixed
 * purchase price.
 */
export async function publishingPrice(
  mandateId: string,
): Promise<
  { ok: true; priceGBP: bigint } | { ok: false; error: string; status: number }
> {
  const mandate = await db.mandate.findUnique({
    where: { id: mandateId },
    select: { listingId: true },
  });
  if (!mandate) return bad("Mandate not found", 404);
  const pricing = await activePricing(mandate.listingId);
  if (!pricing || pricing.mandateId !== mandateId) {
    return bad("Submit your property report before publishing", 409);
  }
  const proposed = pricing.snapshot.price?.proposedGBP
    ? BigInt(pricing.snapshot.price.proposedGBP)
    : null;
  const agreed = await db.listingPriceAgreement.findFirst({
    where: { mandateId },
    orderBy: { agreedAt: "desc" },
    select: { priceGBP: true },
  });
  if (!agreed || proposed === null || agreed.priceGBP !== proposed) {
    return bad(
      "The landlord must agree the price in your latest report before you publish",
      409,
    );
  }
  const missing = missingForPublishing(pricing.snapshot);
  if (missing.length > 0) {
    return bad(`Your report's future vision still needs: ${missing.join(", ")}`, 409);
  }
  return { ok: true, priceGBP: agreed.priceGBP };
}

// ── RICS offer ───────────────────────────────────────────────────────

export async function respondToRicsOffer(
  landlord: LandlordActor,
  alertId: string,
  rawWanted: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (landlord.role !== Role.LANDLORD) return bad("Only the landlord can answer", 403);
  if (!z.uuid().safeParse(alertId).success) return bad("Not found", 404);
  const wanted = rawWanted === "yes" || rawWanted === true;
  const alert = await db.valuationGapAlert.findFirst({
    where: { id: alertId, listing: { ownerId: landlord.profileId } },
    select: { id: true, listingId: true, ricsResponse: true },
  });
  if (!alert) return bad("Not found", 404);
  const updated = await db.valuationGapAlert.updateMany({
    where: { id: alertId, ricsResponse: null },
    data: {
      ricsResponse: wanted
        ? RicsValuationResponse.WANTED
        : RicsValuationResponse.DECLINED,
      respondedAt: now,
    },
  });
  if (updated.count === 0) return bad("You have already answered", 409);
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: wanted ? "RICS_VALUATION_WANTED" : "RICS_VALUATION_DECLINED",
    entity: "ValuationGapAlert",
    entityId: alertId,
    meta: { listingId: alert.listingId },
  });
  return { ok: true };
}

// ── Admin queue ──────────────────────────────────────────────────────

export async function listValuationGapAlerts(options: { open: boolean }) {
  return db.valuationGapAlert.findMany({
    where: options.open ? { reviewedAt: null } : { reviewedAt: { not: null } },
    orderBy: { createdAt: options.open ? "asc" : "desc" },
    take: 200,
    select: {
      id: true,
      reportVersion: true,
      askingPriceGBP: true,
      valuationGBP: true,
      gapBasisPoints: true,
      thresholdBasisPoints: true,
      ricsResponse: true,
      respondedAt: true,
      reviewedAt: true,
      reviewNote: true,
      createdAt: true,
      listing: { select: { id: true, title: true, city: true } },
      report: { select: { report: { select: { agent: { select: { name: true } } } } } },
    },
  });
}

export async function countOpenValuationGapAlerts(): Promise<number> {
  return db.valuationGapAlert.count({ where: { reviewedAt: null } });
}

const noteSchema = z
  .string()
  .max(2000)
  .transform((v) => v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " ").trim())
  .pipe(z.string().max(1000))
  .optional();

export async function reviewValuationGapAlert(
  admin: PriceActor,
  alertId: string,
  rawNote: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!z.uuid().safeParse(alertId).success) return bad("Not found", 404);
  const note = noteSchema.safeParse(typeof rawNote === "string" ? rawNote : undefined);
  if (!note.success) return bad("Keep the note under 1,000 characters");
  const updated = await db.valuationGapAlert.updateMany({
    where: { id: alertId, reviewedAt: null },
    data: { reviewedAt: now, reviewedBy: admin.profileId, reviewNote: note.data || null },
  });
  if (updated.count === 0) return bad("Already reviewed", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "VALUATION_GAP_REVIEWED",
    entity: "ValuationGapAlert",
    entityId: alertId,
    meta: { note: note.data ?? null },
  });
  return { ok: true };
}
