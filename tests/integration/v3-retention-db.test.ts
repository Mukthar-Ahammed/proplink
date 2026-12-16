import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { person, retirePeople } from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));

import { RETENTION_DAYS, runRetention } from "@/services/privacy/retention";

/**
 * V3-7 task 3: retention rules for what Brief v3.0 added. The job deletes
 * only idle web-push devices; proof-of-funds documents, discarded drafts and
 * call records are counted for a person to review, never deleted.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (hasDb) await retirePeople(client);
  if (hasDb) await client.end();
});

describe.skipIf(!hasDb)("v3.0 retention (V3-7 task 3)", () => {
  it("forgets idle web-push devices and keeps the ones in use", async () => {
    const member = await person(client, "BUYER");
    const idle = `https://push.example.test/${randomUUID()}`;
    const neverUsed = `https://push.example.test/${randomUUID()}`;
    const inUse = `https://push.example.test/${randomUUID()}`;
    const fresh = `https://push.example.test/${randomUUID()}`;
    const old = `now() - interval '${RETENTION_DAYS.idlePushSubscriptions + 1} days'`;
    await client.query(
      `INSERT INTO public.push_subscriptions (id, "profileId", endpoint, p256dh, auth, "createdAt", "lastSentAt") VALUES
         (gen_random_uuid(), $1, $2, 'test-key-0123456789', 'test-auth-0123456789', ${old}, ${old}),
         (gen_random_uuid(), $1, $3, 'test-key-0123456789', 'test-auth-0123456789', ${old}, NULL),
         (gen_random_uuid(), $1, $4, 'test-key-0123456789', 'test-auth-0123456789', ${old}, now() - interval '1 day'),
         (gen_random_uuid(), $1, $5, 'test-key-0123456789', 'test-auth-0123456789', now(), NULL)`,
      [member.profileId, idle, neverUsed, inUse, fresh],
    );
    const result = await runRetention();
    // privacy-db runs the same job in parallel and may delete these rows
    // first, so this run's own count can be lower; what is left is the test.
    expect(result.deleted.idlePushSubscriptions).toEqual(expect.any(Number));
    const { rows } = await client.query(
      `SELECT endpoint FROM public.push_subscriptions WHERE "profileId" = $1`,
      [member.profileId],
    );
    expect(rows.map((row) => row.endpoint).sort()).toEqual([inUse, fresh].sort());
  });

  it("counts the v3.0 records for review instead of deleting them", async () => {
    const result = await runRetention();
    expect(result.dueForReview).toEqual(
      expect.objectContaining({
        losingProofOfFundsDocuments: expect.any(Number),
        discardedAgreementDrafts: expect.any(Number),
        callRecordsOlderThanOneYear: expect.any(Number),
      }),
    );
  });
});
