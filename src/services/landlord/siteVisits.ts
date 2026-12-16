import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "@/generated/prisma/client";
import {
  AdminPermission,
  AgentProposalStatus,
  CasePriority,
  CaseSubjectType,
  LandlordListingStatus,
  MandateStatus,
  Role,
  SiteVisitStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { londonHour, londonLocalToUtc } from "@/lib/londonTime";
import { writeAudit } from "@/services/admin/audit";
import { hasAdminPermission } from "@/services/admin/permissions";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { sendSiteVisitEmail, type SiteVisitNotice } from "@/services/email/mailer";
import { visitGateMessage } from "@/services/landlord/agentCompetition";
import type { LandlordActor, ServiceResult } from "@/services/landlord/listings";
import {
  isVerifiedAgent,
  notifyProfile,
  UNVERIFIED_AGENT_MESSAGE,
  type AgentActor,
} from "@/services/landlord/marketplace";

/**
 * Site visits (ADR-084; owner decisions OD-36, OD-39). A verified Agent asks
 * to visit an approved listing with one to three UK times; the Landlord
 * accepts one (that Agent alone then sees the full address and any access
 * notes) or declines; the Agent marks it done after the time; the Landlord
 * may dispute within the window and an Admin decides. An Agent proposes only
 * after a completed visit.
 *
 * Every read and write is scoped by the Agent or the listing owner (no IDOR);
 * status changes are conditional updates, and a database trigger enforces
 * the transitions, the caps and the "listing still in the pool" rule.
 */

export type AdminActor = { profileId: string; legacyUserId: string };

const OPEN = [SiteVisitStatus.REQUESTED, SiteVisitStatus.CONFIRMED];
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** A confirmed visit never marked done expires after this. */
export const CONFIRMED_EXPIRY_DAYS = 7;
/** After a Landlord declines or cancels, the Agent waits before asking again. */
export const REQUEST_COOLDOWN_DAYS = 14;
/** Visits start between 08:00 and 18:59 UK time. */
export const EARLIEST_HOUR = 8;
export const LATEST_HOUR = 18;

export const DEFAULT_SETTINGS = {
  maxOpenPerListing: 5,
  maxOpenPerAgent: 10,
  minNoticeHours: 24,
  maxDaysAhead: 30,
  disputeWindowHours: 72,
};
export type SiteVisitRules = typeof DEFAULT_SETTINGS;

const bad = (error: string, status = 400) => ({ ok: false as const, error, status });

export function siteVisitLimits(profileId: string): LimitSpec[] {
  return [{ kind: "user", identifier: profileId, windowSeconds: 60, limit: 10 }];
}

async function withinLimit(profileId: string) {
  return consumeRateLimits("site_visit_action", siteVisitLimits(profileId));
}

// ── Text ───────────────────────────────────────────────────────────────

const CONTROL =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /(?:\+44\s?|\b0)\d(?:[\s-]?\d){8,9}\b/g;
const URL = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;

/**
 * Free text between Landlord and Agent: plain text only, and no contact
 * details or links (contact goes through PropLink Messages, Q10).
 */
export function cleanVisitText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const out = value
    .normalize("NFKC")
    .replace(CONTROL, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(EMAIL, "[removed]")
    .replace(PHONE, "[removed]")
    .replace(URL, "[removed]")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max)
    .trim();
  return out.length > 0 ? out : null;
}

// ── Settings ─────────────────────────────────────────────────────────

export async function getSiteVisitSettings(): Promise<SiteVisitRules> {
  const row = await db.siteVisitSettings.findUnique({ where: { id: 1 } });
  if (!row) return DEFAULT_SETTINGS;
  return {
    maxOpenPerListing: row.maxOpenPerListing,
    maxOpenPerAgent: row.maxOpenPerAgent,
    minNoticeHours: row.minNoticeHours,
    maxDaysAhead: row.maxDaysAhead,
    disputeWindowHours: row.disputeWindowHours,
  };
}

const settingsSchema = z
  .object({
    maxOpenPerListing: z.coerce.number().int().min(1).max(20),
    maxOpenPerAgent: z.coerce.number().int().min(1).max(50),
    minNoticeHours: z.coerce.number().int().min(1).max(168),
    maxDaysAhead: z.coerce.number().int().min(1).max(90),
    disputeWindowHours: z.coerce.number().int().min(24).max(336),
  })
  .strict();

/** OD-39: the Admin may change the visit rules (listing moderation permission). */
export async function updateSiteVisitSettings(
  admin: AdminActor,
  raw: unknown,
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.LISTING_MODERATION))) {
    return bad("You need the listing moderation permission", 403);
  }
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success) return bad("Check the numbers (each has an allowed range)");
  await db.siteVisitSettings.upsert({
    where: { id: 1 },
    create: { id: 1, ...parsed.data, updatedBy: admin.profileId },
    update: { ...parsed.data, updatedBy: admin.profileId },
  });
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SITE_VISIT_SETTINGS_UPDATED",
    entity: "SiteVisitSettings",
    entityId: "1",
    meta: parsed.data,
  });
  return { ok: true };
}

// ── Notifications ──────────────────────────────────────────────────────

const AGENT_PATH = (listingId: string) => `/agent/marketplace/${listingId}?tab=visit`;
const LANDLORD_PATH = (listingId: string) => `/landlord/listings/${listingId}?tab=visits`;

async function tell(
  profileId: string,
  audience: "agent" | "landlord",
  notice: SiteVisitNotice,
  listing: { id: string; title: string },
) {
  const eventKey = audience === "agent" ? "visit.agent" : "visit.landlord";
  await notifyProfile(profileId, eventKey, (to) =>
    sendSiteVisitEmail({
      to,
      notice,
      listingTitle: listing.title,
      path: audience === "agent" ? AGENT_PATH(listing.id) : LANDLORD_PATH(listing.id),
    }),
  );
}

// ── Agent ────────────────────────────────────────────────────────────

const requestSchema = z
  .object({
    slots: z.array(z.string().max(40)).max(3),
    message: z.string().max(2000).optional(),
  })
  .strict();

/** Checks and converts the Agent's UK times. Exported for tests. */
export function parseSlots(
  raw: string[],
  rules: SiteVisitRules,
  now: Date,
): { ok: true; slots: Date[] } | { ok: false; error: string } {
  const given = raw.map((value) => value.trim()).filter(Boolean);
  if (given.length === 0) return { ok: false, error: "Suggest at least one time" };
  const slots: Date[] = [];
  for (const value of given) {
    const slot = londonLocalToUtc(value);
    if (!slot) return { ok: false, error: "Enter each time as a date and time" };
    if (slot.getTime() < now.getTime() + rules.minNoticeHours * HOUR_MS) {
      return {
        ok: false,
        error: `Give the landlord at least ${rules.minNoticeHours} hours' notice`,
      };
    }
    if (slot.getTime() > now.getTime() + rules.maxDaysAhead * DAY_MS) {
      return {
        ok: false,
        error: `Choose times within the next ${rules.maxDaysAhead} days`,
      };
    }
    const hour = londonHour(slot);
    if (hour < EARLIEST_HOUR || hour > LATEST_HOUR) {
      return { ok: false, error: "Choose times between 08:00 and 19:00 (UK time)" };
    }
    if (!slots.some((existing) => existing.getTime() === slot.getTime()))
      slots.push(slot);
  }
  slots.sort((a, b) => a.getTime() - b.getTime());
  return { ok: true, slots };
}

/** The listing is approved and in the pool (no offered or active mandate). */
async function openListing(listingId: string) {
  return db.landlordListing.findFirst({
    where: {
      id: listingId,
      status: LandlordListingStatus.APPROVED,
      mandates: {
        none: { status: { in: [MandateStatus.OFFERED, MandateStatus.ACTIVE] } },
      },
    },
    select: { id: true, title: true, ownerId: true },
  });
}

function isCapViolation(error: unknown): string | null {
  const message = error instanceof Error ? error.message : "";
  if (/maximum number of open visits/.test(message)) {
    return "This property already has the maximum number of visits booked. Try again later.";
  }
  if (/maximum number of open visit requests/.test(message)) {
    return "You have the maximum number of open visit requests. Finish or cancel one first.";
  }
  if (/not open to visits/.test(message))
    return "This listing is no longer open to visits";
  return null;
}

export async function requestVisit(
  agent: AgentActor,
  listingId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult<{ id: string }>> {
  if (!(await withinLimit(agent.profileId)))
    return bad("Too many actions; wait a minute", 429);
  if (!(await isVerifiedAgent(agent))) return bad(UNVERIFIED_AGENT_MESSAGE, 403);
  if (!z.uuid().safeParse(listingId).success) return bad("Listing not found", 404);
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return bad("Check the times you suggested");
  const rules = await getSiteVisitSettings();
  const slots = parseSlots(parsed.data.slots, rules, now);
  if (!slots.ok) return bad(slots.error);

  const listing = await openListing(listingId);
  if (!listing) return bad("This listing is no longer open to visits", 404);
  // ADR-092: in a competition round only shortlisted agents visit.
  const notShortlisted = await visitGateMessage(agent.profileId, listingId);
  if (notShortlisted) return bad(notShortlisted, 409);
  await expireStaleVisits(now, listingId);

  const [proposal, history, listingOpen, agentOpen] = await Promise.all([
    db.agentProposal.findUnique({
      where: { listingId_agentId: { listingId, agentId: agent.profileId } },
      select: { status: true },
    }),
    db.siteVisit.findMany({
      where: { listingId, agentId: agent.profileId },
      select: { status: true, respondedAt: true, cancelledAt: true, cancelledBy: true },
    }),
    db.siteVisit.count({ where: { listingId, status: { in: OPEN } } }),
    db.siteVisit.count({ where: { agentId: agent.profileId, status: { in: OPEN } } }),
  ]);
  if (
    proposal?.status === AgentProposalStatus.DECLINED ||
    proposal?.status === AgentProposalStatus.SELECTED
  ) {
    return bad("The landlord has already decided on your proposal", 409);
  }
  if (history.some((visit) => OPEN.includes(visit.status as never))) {
    return bad("You already have a visit request for this property", 409);
  }
  if (
    history.some(
      (visit) =>
        visit.status === SiteVisitStatus.COMPLETED ||
        visit.status === SiteVisitStatus.DISPUTED,
    )
  ) {
    return bad("You have already visited this property", 409);
  }
  const cooldownStart = now.getTime() - REQUEST_COOLDOWN_DAYS * DAY_MS;
  const recentlyRefused = history.some(
    (visit) =>
      (visit.status === SiteVisitStatus.DECLINED &&
        (visit.respondedAt?.getTime() ?? 0) > cooldownStart) ||
      (visit.status === SiteVisitStatus.CANCELLED &&
        visit.cancelledBy !== agent.profileId &&
        (visit.cancelledAt?.getTime() ?? 0) > cooldownStart) ||
      visit.status === SiteVisitStatus.NO_SHOW,
  );
  if (recentlyRefused) {
    return bad("The landlord turned down your last visit. You can't ask again yet.", 409);
  }
  if (listingOpen >= rules.maxOpenPerListing) {
    return bad(
      "This property already has the maximum number of visits booked. Try again later.",
      409,
    );
  }
  if (agentOpen >= rules.maxOpenPerAgent) {
    return bad(
      "You have the maximum number of open visit requests. Finish or cancel one first.",
      409,
    );
  }

  const id = randomUUID();
  try {
    await db.siteVisit.create({
      data: {
        id,
        listingId,
        agentId: agent.profileId,
        proposedSlots: slots.slots,
        agentMessage: cleanVisitText(parsed.data.message, 500),
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return bad("You already have a visit request for this property", 409);
    }
    const friendly = isCapViolation(error);
    if (friendly) return bad(friendly, 409);
    throw error;
  }
  await writeAudit({
    actorUserId: agent.legacyUserId,
    action: "SITE_VISIT_REQUESTED",
    entity: "SiteVisit",
    entityId: id,
    meta: { listingId, slots: slots.slots.length },
  });
  await tell(listing.ownerId, "landlord", "requested", listing);
  return { ok: true, data: { id } };
}

/** The Agent's own visit with the listing it belongs to. */
async function agentVisit(agent: AgentActor, visitId: string) {
  if (!z.uuid().safeParse(visitId).success) return null;
  return db.siteVisit.findFirst({
    where: { id: visitId, agentId: agent.profileId },
    select: {
      id: true,
      status: true,
      confirmedSlot: true,
      listing: { select: { id: true, title: true, ownerId: true } },
    },
  });
}

export async function cancelVisitAsAgent(
  agent: AgentActor,
  visitId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await withinLimit(agent.profileId)))
    return bad("Too many actions; wait a minute", 429);
  if (agent.role !== Role.AGENT) return bad("Agents only", 403);
  const visit = await agentVisit(agent, visitId);
  if (!visit) return bad("Visit not found", 404);
  const result = await db.siteVisit.updateMany({
    where: { id: visit.id, agentId: agent.profileId, status: { in: OPEN } },
    data: {
      status: SiteVisitStatus.CANCELLED,
      cancelledAt: now,
      cancelledBy: agent.profileId,
      responseReason: cleanVisitText(rawReason, 500),
    },
  });
  if (result.count === 0) return bad("This visit can't be cancelled now", 409);
  await writeAudit({
    actorUserId: agent.legacyUserId,
    action: "SITE_VISIT_CANCELLED",
    entity: "SiteVisit",
    entityId: visit.id,
    meta: { by: "agent", was: visit.status },
  });
  await tell(visit.listing.ownerId, "landlord", "cancelled_by_agent", visit.listing);
  return { ok: true };
}

/** After the confirmed time, the Agent records that the visit happened. */
export async function markVisitDone(
  agent: AgentActor,
  visitId: string,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await withinLimit(agent.profileId)))
    return bad("Too many actions; wait a minute", 429);
  if (!(await isVerifiedAgent(agent))) return bad(UNVERIFIED_AGENT_MESSAGE, 403);
  const visit = await agentVisit(agent, visitId);
  if (!visit) return bad("Visit not found", 404);
  if (visit.status !== SiteVisitStatus.CONFIRMED || !visit.confirmedSlot) {
    return bad("Only a confirmed visit can be marked as done", 409);
  }
  if (visit.confirmedSlot.getTime() > now.getTime()) {
    return bad("You can mark the visit as done once its time has started", 409);
  }
  const result = await db.siteVisit.updateMany({
    where: {
      id: visit.id,
      agentId: agent.profileId,
      status: SiteVisitStatus.CONFIRMED,
      confirmedSlot: { lte: now },
    },
    data: { status: SiteVisitStatus.COMPLETED, completedAt: now },
  });
  if (result.count === 0) return bad("This visit changed; reload and try again", 409);
  await writeAudit({
    actorUserId: agent.legacyUserId,
    action: "SITE_VISIT_COMPLETED",
    entity: "SiteVisit",
    entityId: visit.id,
  });
  await tell(visit.listing.ownerId, "landlord", "completed", visit.listing);
  return { ok: true };
}

/** The Agent's visits across listings, newest first (their own only). */
export async function listAgentVisits(agent: AgentActor) {
  if (agent.role !== Role.AGENT) return [];
  return db.siteVisit.findMany({
    where: { agentId: agent.profileId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      status: true,
      proposedSlots: true,
      confirmedSlot: true,
      createdAt: true,
      listing: { select: { id: true, title: true, city: true } },
    },
  });
}

// ── Landlord ─────────────────────────────────────────────────────────

/** Visits on the Landlord's own listing, with who is asking. */
export async function listVisitsForOwner(landlord: LandlordActor, listingId: string) {
  if (landlord.role !== Role.LANDLORD) return null;
  if (!z.uuid().safeParse(listingId).success) return null;
  const listing = await db.landlordListing.findFirst({
    where: { id: listingId, ownerId: landlord.profileId },
    select: { id: true },
  });
  if (!listing) return null;
  const [visits, rules] = await Promise.all([
    db.siteVisit.findMany({
      where: { listingId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        status: true,
        proposedSlots: true,
        confirmedSlot: true,
        agentMessage: true,
        accessNotes: true,
        responseReason: true,
        cancelledBy: true,
        completedAt: true,
        disputedAt: true,
        disputeReason: true,
        resolution: true,
        createdAt: true,
        agent: {
          select: {
            id: true,
            name: true,
            verificationBadge: { select: { awardedAt: true } },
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
        },
      },
    }),
    getSiteVisitSettings(),
  ]);
  return visits.map(({ agent, ...visit }) => ({
    ...visit,
    agentName:
      agent.legacyUser?.agentProfiles[0]?.agencyName ??
      agent.companyCheck?.companyName ??
      agent.name ??
      "A verified agent",
    agentVerified: Boolean(agent.verificationBadge),
    disputeUntil:
      visit.status === SiteVisitStatus.COMPLETED && visit.completedAt
        ? new Date(visit.completedAt.getTime() + rules.disputeWindowHours * HOUR_MS)
        : null,
  }));
}

/** The Landlord's own visit (scoped through the listing owner). */
async function ownerVisit(landlord: LandlordActor, visitId: string) {
  if (landlord.role !== Role.LANDLORD) return null;
  if (!z.uuid().safeParse(visitId).success) return null;
  return db.siteVisit.findFirst({
    where: { id: visitId, listing: { ownerId: landlord.profileId } },
    select: {
      id: true,
      status: true,
      agentId: true,
      proposedSlots: true,
      completedAt: true,
      listing: { select: { id: true, title: true } },
    },
  });
}

const acceptSchema = z
  .object({ slot: z.string().max(40), accessNotes: z.string().max(2000).optional() })
  .strict();

/** Accepting shares the full address and access notes with this Agent only. */
export async function acceptVisit(
  landlord: LandlordActor,
  visitId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await withinLimit(landlord.profileId)))
    return bad("Too many actions; wait a minute", 429);
  const parsed = acceptSchema.safeParse(raw);
  if (!parsed.success) return bad("Choose one of the suggested times");
  const visit = await ownerVisit(landlord, visitId);
  if (!visit) return bad("Visit not found", 404);
  if (visit.status !== SiteVisitStatus.REQUESTED) {
    return bad("This visit request is no longer open", 409);
  }
  const chosen = visit.proposedSlots.find(
    (slot) => slot.toISOString() === parsed.data.slot,
  );
  if (!chosen) return bad("Choose one of the suggested times");
  if (chosen.getTime() <= now.getTime()) return bad("That time has already passed", 409);
  let count: number;
  try {
    ({ count } = await db.siteVisit.updateMany({
      where: { id: visit.id, status: SiteVisitStatus.REQUESTED },
      data: {
        status: SiteVisitStatus.CONFIRMED,
        confirmedSlot: chosen,
        respondedAt: now,
        accessNotes: cleanVisitText(parsed.data.accessNotes, 500),
      },
    }));
  } catch (error) {
    const friendly = isCapViolation(error);
    if (friendly) return bad(friendly, 409);
    throw error;
  }
  if (count === 0) return bad("This visit request is no longer open", 409);
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "SITE_VISIT_CONFIRMED",
    entity: "SiteVisit",
    entityId: visit.id,
    // OD-36: accepting is the moment the full address is shared.
    meta: { listingId: visit.listing.id, agentId: visit.agentId, addressShared: true },
  });
  await tell(visit.agentId, "agent", "confirmed", visit.listing);
  return { ok: true };
}

export async function declineVisit(
  landlord: LandlordActor,
  visitId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await withinLimit(landlord.profileId)))
    return bad("Too many actions; wait a minute", 429);
  const visit = await ownerVisit(landlord, visitId);
  if (!visit) return bad("Visit not found", 404);
  const result = await db.siteVisit.updateMany({
    where: { id: visit.id, status: SiteVisitStatus.REQUESTED },
    data: {
      status: SiteVisitStatus.DECLINED,
      respondedAt: now,
      responseReason: cleanVisitText(rawReason, 500),
    },
  });
  if (result.count === 0) return bad("This visit request is no longer open", 409);
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "SITE_VISIT_DECLINED",
    entity: "SiteVisit",
    entityId: visit.id,
  });
  await tell(visit.agentId, "agent", "declined", visit.listing);
  return { ok: true };
}

/** Cancelling a confirmed visit also takes the address away again. */
export async function cancelVisitAsLandlord(
  landlord: LandlordActor,
  visitId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await withinLimit(landlord.profileId)))
    return bad("Too many actions; wait a minute", 429);
  const visit = await ownerVisit(landlord, visitId);
  if (!visit) return bad("Visit not found", 404);
  const result = await db.siteVisit.updateMany({
    where: { id: visit.id, status: { in: OPEN } },
    data: {
      status: SiteVisitStatus.CANCELLED,
      cancelledAt: now,
      cancelledBy: landlord.profileId,
      responseReason: cleanVisitText(rawReason, 500),
    },
  });
  if (result.count === 0) return bad("This visit can't be cancelled now", 409);
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "SITE_VISIT_CANCELLED",
    entity: "SiteVisit",
    entityId: visit.id,
    meta: { by: "landlord", was: visit.status },
  });
  await tell(visit.agentId, "agent", "cancelled_by_landlord", visit.listing);
  return { ok: true };
}

const disputeSchema = z
  .string()
  .transform((value) => cleanVisitText(value, 1000) ?? "")
  .pipe(z.string().min(10, "Tell PropLink what happened (at least 10 characters)"));

/** OD-39: within the window the Landlord says the visit did not happen. */
export async function disputeVisit(
  landlord: LandlordActor,
  visitId: string,
  rawReason: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await withinLimit(landlord.profileId)))
    return bad("Too many actions; wait a minute", 429);
  const reason = disputeSchema.safeParse(typeof rawReason === "string" ? rawReason : "");
  if (!reason.success) return bad(reason.error.issues[0]?.message ?? "Add a reason");
  const visit = await ownerVisit(landlord, visitId);
  if (!visit) return bad("Visit not found", 404);
  const rules = await getSiteVisitSettings();
  if (visit.status !== SiteVisitStatus.COMPLETED || !visit.completedAt) {
    return bad("Only a visit marked as done can be disputed", 409);
  }
  const deadline = visit.completedAt.getTime() + rules.disputeWindowHours * HOUR_MS;
  if (now.getTime() > deadline) {
    return bad(`Disputes must be raised within ${rules.disputeWindowHours} hours`, 409);
  }
  const result = await db.siteVisit.updateMany({
    where: {
      id: visit.id,
      status: SiteVisitStatus.COMPLETED,
      completedAt: { gte: new Date(now.getTime() - rules.disputeWindowHours * HOUR_MS) },
    },
    data: {
      status: SiteVisitStatus.DISPUTED,
      disputedAt: now,
      disputeReason: reason.data,
    },
  });
  if (result.count === 0) return bad("This visit changed; reload and try again", 409);
  await writeAudit({
    actorUserId: landlord.legacyUserId,
    action: "SITE_VISIT_DISPUTED",
    entity: "SiteVisit",
    entityId: visit.id,
  });
  // Goes to the Admin case queue (with its SLA) as well as the visits page.
  try {
    const { openOrJoinCase } = await import("@/services/admin/cases");
    await openOrJoinCase({
      subjectType: CaseSubjectType.USER,
      subjectId: visit.agentId,
      title: "Site visit dispute",
      reporterId: landlord.profileId,
      report: `A landlord says a site visit marked as done did not happen (visit ${visit.id}). Decide it under Admin → Site visits. Landlord's reason: ${reason.data}`,
      priority: CasePriority.NORMAL,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "site_visit.case_failed",
        visitId: visit.id,
        error: String(error),
      }),
    );
  }
  return { ok: true };
}

// ── Admin ─────────────────────────────────────────────────────────────

export async function listDisputedVisits(admin: AdminActor) {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.CASE_MANAGEMENT))) {
    return null;
  }
  return db.siteVisit.findMany({
    where: { status: SiteVisitStatus.DISPUTED },
    orderBy: { disputedAt: "asc" },
    take: 100,
    select: {
      id: true,
      confirmedSlot: true,
      completedAt: true,
      disputedAt: true,
      disputeReason: true,
      agentMessage: true,
      agent: { select: { id: true, name: true } },
      listing: { select: { id: true, title: true, city: true } },
    },
  });
}

const resolveSchema = z
  .object({
    outcome: z.enum(["COMPLETED", "NO_SHOW"]),
    resolution: z
      .string()
      .transform((value) => cleanVisitText(value, 1000) ?? "")
      .pipe(z.string().min(10, "Write the decision (at least 10 characters)")),
  })
  .strict();

/**
 * The Admin decides a dispute. NO_SHOW withdraws the Agent's open proposal
 * (it rested on the visit) and closes their chat for the listing.
 */
export async function resolveVisitDispute(
  admin: AdminActor,
  visitId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<ServiceResult> {
  if (!(await hasAdminPermission(admin.profileId, AdminPermission.CASE_MANAGEMENT))) {
    return bad("You need the case management permission", 403);
  }
  if (!z.uuid().safeParse(visitId).success) return bad("Visit not found", 404);
  const parsed = resolveSchema.safeParse(raw);
  if (!parsed.success)
    return bad(parsed.error.issues[0]?.message ?? "Check the decision");
  const visit = await db.siteVisit.findFirst({
    where: { id: visitId, status: SiteVisitStatus.DISPUTED },
    select: {
      id: true,
      agentId: true,
      listing: { select: { id: true, title: true, ownerId: true } },
    },
  });
  if (!visit) return bad("This dispute is already decided", 409);
  const noShow = parsed.data.outcome === "NO_SHOW";
  const decided = await db.$transaction(async (tx) => {
    const updated = await tx.siteVisit.updateMany({
      where: { id: visit.id, status: SiteVisitStatus.DISPUTED },
      data: {
        status: noShow ? SiteVisitStatus.NO_SHOW : SiteVisitStatus.COMPLETED,
        resolvedAt: now,
        resolvedBy: admin.profileId,
        resolution: parsed.data.resolution,
      },
    });
    if (updated.count === 0) return false;
    if (noShow) {
      await tx.agentProposal.updateMany({
        where: {
          listingId: visit.listing.id,
          agentId: visit.agentId,
          status: AgentProposalStatus.SUBMITTED,
          addressGrandfathered: false,
        },
        data: { status: AgentProposalStatus.WITHDRAWN, withdrawnAt: now },
      });
    }
    return true;
  });
  if (!decided) return bad("This dispute is already decided", 409);
  await writeAudit({
    actorUserId: admin.legacyUserId,
    action: "SITE_VISIT_DISPUTE_RESOLVED",
    entity: "SiteVisit",
    entityId: visit.id,
    meta: { outcome: parsed.data.outcome },
  });
  if (noShow) {
    const { closePrivateListingThread } = await import("@/services/chat/threads");
    await closePrivateListingThread(
      visit.listing.id,
      visit.agentId,
      "Site visit did not take place",
      admin.profileId,
    );
  }
  const notice = noShow ? "disputed_upheld" : "disputed_rejected";
  await tell(visit.agentId, "agent", notice, visit.listing);
  await tell(visit.listing.ownerId, "landlord", notice, visit.listing);
  return { ok: true };
}

// ── Pipeline events and housekeeping ─────────────────────────────────

/**
 * Cancels open visits when the listing leaves the pool: a mandate became
 * active (other Agents only) or the Landlord withdrew the listing.
 */
export async function cancelOpenVisits(
  listingId: string,
  options: { exceptAgentId?: string; actorId: string | null; reason: string },
  now: Date = new Date(),
): Promise<number> {
  const where = {
    listingId,
    status: { in: OPEN },
    ...(options.exceptAgentId ? { agentId: { not: options.exceptAgentId } } : {}),
  };
  const affected = await db.siteVisit.findMany({
    where,
    select: { agentId: true, listing: { select: { id: true, title: true } } },
  });
  if (affected.length === 0) return 0;
  const result = await db.siteVisit.updateMany({
    where,
    data: {
      status: SiteVisitStatus.CANCELLED,
      cancelledAt: now,
      cancelledBy: options.actorId,
      responseReason: options.reason.slice(0, 500),
    },
  });
  for (const visit of affected) {
    await tell(visit.agentId, "agent", "cancelled_by_landlord", visit.listing);
  }
  return result.count;
}

/**
 * Requests whose every suggested time has passed, and confirmed visits never
 * marked done within a week, expire. Called by the daily job and before a
 * new request on the listing, so stale requests never hold a place.
 */
export async function expireStaleVisits(now: Date = new Date(), listingId?: string) {
  const listingFilter = listingId
    ? Prisma.sql`AND "listingId" = ${listingId}::uuid`
    : Prisma.empty;
  const requested = await db.$executeRaw`
    UPDATE public.site_visits SET status = 'EXPIRED', "updatedAt" = ${now}
    WHERE status = 'REQUESTED'
      AND (SELECT max(s) FROM unnest("proposedSlots") AS s) <= ${now}
      ${listingFilter}
  `;
  const confirmed = await db.siteVisit.updateMany({
    where: {
      status: SiteVisitStatus.CONFIRMED,
      confirmedSlot: { lt: new Date(now.getTime() - CONFIRMED_EXPIRY_DAYS * DAY_MS) },
      ...(listingId ? { listingId } : {}),
    },
    data: { status: SiteVisitStatus.EXPIRED },
  });
  return { expiredRequests: requested, expiredConfirmed: confirmed.count };
}

/** One reminder to both sides for visits starting in the next 24 hours. */
export async function remindUpcomingVisits(now: Date = new Date()) {
  const due = await db.siteVisit.findMany({
    where: {
      status: SiteVisitStatus.CONFIRMED,
      reminderSentAt: null,
      confirmedSlot: { gt: now, lte: new Date(now.getTime() + DAY_MS) },
    },
    select: {
      id: true,
      agentId: true,
      listing: { select: { id: true, title: true, ownerId: true } },
    },
    take: 500,
  });
  let reminded = 0;
  for (const visit of due) {
    // Claim the reminder first so overlapping runs never send it twice.
    const claimed = await db.siteVisit.updateMany({
      where: { id: visit.id, reminderSentAt: null, status: SiteVisitStatus.CONFIRMED },
      data: { reminderSentAt: now },
    });
    if (claimed.count === 0) continue;
    await tell(visit.agentId, "agent", "reminder", visit.listing);
    await tell(visit.listing.ownerId, "landlord", "reminder", visit.listing);
    reminded += 1;
  }
  return { visitReminders: reminded };
}
