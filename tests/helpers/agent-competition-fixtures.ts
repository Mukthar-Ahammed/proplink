import { randomUUID } from "node:crypto";

import type { Client } from "pg";

/**
 * ADR-092: a listing that was already in flight when agent competitions
 * shipped keeps the earlier rules (visit first, then propose; the Landlord
 * chooses at any time). Database tests of those rules, and fixtures that only
 * need a mandate quickly, mark their listing this way. The competition flow
 * itself is covered by agent-competition-db.test.ts.
 */
export async function legacyRound(client: Client, listingId: string): Promise<void> {
  await client.query(
    `INSERT INTO public.agent_competitions (id, "listingId", status, "closesAt", "settingsVersion")
     VALUES ($1, $2, 'LEGACY', now() + interval '1 second', 0)`,
    [randomUUID(), listingId],
  );
}
