import "server-only";

import { getServerEnv } from "@/env";
import { cached } from "@/lib/redis";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { MockPostcodeLookupService } from "@/services/maps/mockPostcodeLookup";
import { isValidUkPostcode, normalisePostcode } from "@/services/maps/postcode";
import { PostcodesIoLookupService } from "@/services/maps/postcodesIoLookup";
import type {
  PostcodeLocation,
  PostcodeLookupResult,
  PostcodeLookupService,
} from "@/services/maps/postcodeLookupTypes";

export type {
  PostcodeLocation,
  PostcodeLookupResult,
} from "@/services/maps/postcodeLookupTypes";

/**
 * Postcode → area (ADR-083). The browser asks through a server action; the
 * server also re-runs the lookup whenever it saves a postcode, so stored
 * location fields never come from the client.
 */

// Postcodes rarely move: cache found results for 30 days (cache first, AGENTS.md).
const CACHE_TTL_SECONDS = 60 * 60 * 24 * 30;

let override: PostcodeLookupService | undefined;

/** Tests only. */
export function setPostcodeLookupForTests(service: PostcodeLookupService | undefined) {
  override = service;
}

function provider(): PostcodeLookupService {
  if (override) return override;
  const env = getServerEnv();
  if (env.POSTCODE_LOOKUP_PROVIDER === "postcodes_io")
    return new PostcodesIoLookupService();
  if (!env.ALLOW_MOCKS)
    throw new Error("The mock postcode lookup cannot run in production");
  return new MockPostcodeLookupService();
}

class NotCached extends Error {
  constructor(readonly result: PostcodeLookupResult) {
    super("postcode lookup result not cached");
  }
}

/** Cached lookup of an already-validated postcode. Only "found" is cached. */
async function lookupCached(postcode: string): Promise<PostcodeLookupResult> {
  try {
    const location = await cached<PostcodeLocation>(
      `postcode:uk:${postcode}`,
      CACHE_TTL_SECONDS,
      async () => {
        const result = await provider().lookup(postcode);
        if (result.status !== "found") throw new NotCached(result);
        return result.location;
      },
    );
    return { status: "found", location };
  } catch (error) {
    if (error instanceof NotCached) return error.result;
    console.error(JSON.stringify({ event: "postcode_lookup.error" }));
    return { status: "unavailable" };
  }
}

export function postcodeLookupLimits(profileId: string): LimitSpec[] {
  return [{ kind: "user", identifier: profileId, windowSeconds: 60, limit: 30 }];
}

export type UserPostcodeLookup =
  PostcodeLookupResult | { status: "invalid" } | { status: "rate_limited" };

/**
 * Format check, per-user rate limit, then the cached lookup. Every caller is a
 * signed-in user; the profile id keys the rate limit.
 */
export async function lookupPostcodeForUser(
  profileId: string,
  raw: unknown,
): Promise<UserPostcodeLookup> {
  if (typeof raw !== "string" || raw.length > 20 || !isValidUkPostcode(raw)) {
    return { status: "invalid" };
  }
  const allowed = await consumeRateLimits(
    "postcode_lookup",
    postcodeLookupLimits(profileId),
  );
  if (!allowed) return { status: "rate_limited" };
  return lookupCached(normalisePostcode(raw));
}
