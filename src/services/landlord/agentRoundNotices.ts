import "server-only";

import { db } from "@/lib/db";
import {
  sendRoundReviewedEmail,
  sendRoundScoredAgentEmail,
  sendRoundScoredLandlordEmail,
  sendShortlistedEmail,
} from "@/services/email/mailer";
import { notifyProfile } from "@/services/landlord/marketplace";
import type { ScoreResult } from "@/services/scoring/engine";

/**
 * Emails for the agent competition round (ADR-110, completing ADR-092):
 * "scores are ready" to the Landlord and to every Agent who offered (their
 * own rank only), and "you are shortlisted" to the Agent. Each goes through
 * the person's notification preferences and never undoes the action.
 */

async function listingFor(listingId: string) {
  return db.landlordListing.findUnique({
    where: { id: listingId },
    select: { id: true, title: true, ownerId: true },
  });
}

/** A round was scored: tell the Landlord, and each Agent their own result. */
export async function tellRoundScored(listingId: string, results: ScoreResult[]) {
  if (results.length === 0) return;
  const listing = await listingFor(listingId);
  if (!listing) return;
  const params = { listingTitle: listing.title, listingId: listing.id };
  await notifyProfile(listing.ownerId, "competition.scored", (to) =>
    sendRoundScoredLandlordEmail({ to, ...params, offers: results.length }),
  );
  for (const result of results) {
    if (!result.ownerId) continue;
    await notifyProfile(result.ownerId, "competition.scored", (to) =>
      sendRoundScoredAgentEmail({
        to,
        ...params,
        rank: result.rank,
        entries: results.length,
        total: result.total,
      }),
    );
  }
}

/** The Landlord shortlisted an Agent for a free valuation visit. */
export async function tellShortlisted(agentId: string, listingId: string) {
  const listing = await listingFor(listingId);
  if (!listing) return;
  await notifyProfile(agentId, "competition.shortlisted", (to) =>
    sendShortlistedEmail({ to, listingTitle: listing.title, listingId: listing.id }),
  );
}

/** An Admin changed the top-ranked agent after a review. */
export async function tellRoundReviewed(listingId: string) {
  const listing = await listingFor(listingId);
  if (!listing) return;
  await notifyProfile(listing.ownerId, "competition.scored", (to) =>
    sendRoundReviewedEmail({ to, listingTitle: listing.title, listingId: listing.id }),
  );
}
