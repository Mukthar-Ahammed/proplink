import "server-only";

import { AgentProposalStatus, SiteVisitStatus } from "@/generated/prisma/enums";
import { db } from "@/lib/db";

/**
 * What a site visit unlocks for an Agent (ADR-084, OD-36, OD-39). Kept apart
 * from the visit workflow so the marketplace can ask without importing it.
 *
 * - The full address: while the Landlord-accepted visit is CONFIRMED, and
 *   after it is COMPLETED (or DISPUTED, pending an Admin) as long as the
 *   Agent's proposal is not withdrawn or declined. Never after NO_SHOW,
 *   decline, cancellation or expiry. The marketplace itself hides listings
 *   with another Agent's offered or active mandate, which ends access too.
 * - Sending a proposal: only after a COMPLETED visit (OD-39).
 */

export type AgentVisitView = {
  id: string;
  status: SiteVisitStatus;
  proposedSlots: Date[];
  confirmedSlot: Date | null;
  agentMessage: string | null;
  accessNotes: string | null;
  responseReason: string | null;
  respondedAt: Date | null;
  completedAt: Date | null;
  disputedAt: Date | null;
  createdAt: Date;
};

const VISIT_SELECT = {
  id: true,
  status: true,
  proposedSlots: true,
  confirmedSlot: true,
  agentMessage: true,
  accessNotes: true,
  responseReason: true,
  respondedAt: true,
  completedAt: true,
  disputedAt: true,
  createdAt: true,
} as const;

/** The Agent's most recent visit on the listing, if any. */
export async function latestVisit(
  agentId: string,
  listingId: string,
): Promise<AgentVisitView | null> {
  return db.siteVisit.findFirst({
    where: { agentId, listingId },
    orderBy: { createdAt: "desc" },
    select: VISIT_SELECT,
  });
}

export function addressUnlockedByVisit(
  visit: Pick<AgentVisitView, "status"> | null,
  proposalStatus: AgentProposalStatus | null,
): boolean {
  if (!visit) return false;
  if (visit.status === SiteVisitStatus.CONFIRMED) return true;
  if (
    visit.status === SiteVisitStatus.COMPLETED ||
    visit.status === SiteVisitStatus.DISPUTED
  ) {
    return (
      proposalStatus !== AgentProposalStatus.WITHDRAWN &&
      proposalStatus !== AgentProposalStatus.DECLINED
    );
  }
  return false;
}

/** OD-39: an Agent proposes only after a visit that took place. */
export async function hasCompletedVisit(agentId: string, listingId: string) {
  const visit = await db.siteVisit.findFirst({
    where: { agentId, listingId, status: SiteVisitStatus.COMPLETED },
    select: { id: true },
  });
  return Boolean(visit);
}

/** Access notes are for the confirmed visit only. */
export function visibleAccessNotes(visit: AgentVisitView | null): string | null {
  return visit?.status === SiteVisitStatus.CONFIRMED ? visit.accessNotes : null;
}
