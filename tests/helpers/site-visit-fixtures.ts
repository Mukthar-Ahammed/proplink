import { randomUUID } from "node:crypto";

import type { Client } from "pg";

/**
 * ADR-084 (OD-39): an Agent proposes only after a completed site visit. Walks
 * one visit through the database guard's allowed path (requested → confirmed
 * → completed) so database tests can send proposals. The time is in the past:
 * only the service insists on future times.
 */
export async function completeSiteVisit(
  client: Client,
  listingId: string,
  agentId: string,
): Promise<string> {
  const id = randomUUID();
  const slot = new Date(Date.now() - 2 * 3_600_000);
  await client.query(
    `INSERT INTO public.site_visits (id, "listingId", "agentId", "proposedSlots", "updatedAt")
     VALUES ($1, $2, $3, ARRAY[$4::timestamp(3)], now())`,
    [id, listingId, agentId, slot],
  );
  await client.query(
    `UPDATE public.site_visits
        SET status = 'CONFIRMED', "confirmedSlot" = $2::timestamp(3), "respondedAt" = now(), "updatedAt" = now()
      WHERE id = $1`,
    [id, slot],
  );
  await client.query(
    `UPDATE public.site_visits
        SET status = 'COMPLETED', "completedAt" = now(), "updatedAt" = now()
      WHERE id = $1`,
    [id],
  );
  return id;
}
