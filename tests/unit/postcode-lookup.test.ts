import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/redis", () => ({
  cached: vi.fn((_key: string, _ttl: number, compute: () => Promise<unknown>) =>
    compute(),
  ),
}));
vi.mock("@/services/auth/supabaseAuthService", () => ({ consumeRateLimits: vi.fn() }));

import { cached } from "@/lib/redis";
import { consumeRateLimits } from "@/services/auth/supabaseAuthService";
import { MockPostcodeLookupService } from "@/services/maps/mockPostcodeLookup";
import {
  lookupPostcodeForUser,
  postcodeLookupLimits,
  setPostcodeLookupForTests,
} from "@/services/maps/postcodeLookup";
import {
  POSTCODES_IO_BASE,
  PostcodesIoLookupService,
} from "@/services/maps/postcodesIoLookup";

const PROFILE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe("PostcodesIoLookupService (ADR-083)", () => {
  it("calls the fixed host with only the postcode, no redirects, a timeout", async () => {
    const fetchImpl = respond(200, {
      status: 200,
      result: {
        postcode: "LS1 1AA",
        admin_district: "Leeds",
        region: "Yorkshire and The Humber",
        country: "England",
        latitude: 53.8,
        longitude: -1.55,
      },
    });
    const result = await new PostcodesIoLookupService(fetchImpl).lookup("LS1 1AA");
    expect(result).toEqual({
      status: "found",
      location: {
        postcode: "LS1 1AA",
        adminDistrict: "Leeds",
        region: "Yorkshire and The Humber",
        latitude: 53.8,
        longitude: -1.55,
      },
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${POSTCODES_IO_BASE}LS11AA`);
    expect(init).toMatchObject({ redirect: "error", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses the nation when there is no English region", async () => {
    const fetchImpl = respond(200, {
      status: 200,
      result: {
        postcode: "EH1 1AA",
        admin_district: "City of Edinburgh",
        region: null,
        country: "Scotland",
        latitude: null,
        longitude: null,
      },
    });
    expect(await new PostcodesIoLookupService(fetchImpl).lookup("EH1 1AA")).toMatchObject(
      {
        status: "found",
        location: { region: "Scotland", latitude: null, longitude: null },
      },
    );
  });

  it("maps 404 to not found, and errors or odd bodies to unavailable", async () => {
    expect(
      await new PostcodesIoLookupService(respond(404, { status: 404 })).lookup("ZZ1 1ZZ"),
    ).toEqual({ status: "not_found" });
    expect(
      await new PostcodesIoLookupService(respond(500, {})).lookup("LS1 1AA"),
    ).toEqual({ status: "unavailable" });
    expect(
      await new PostcodesIoLookupService(
        respond(200, { status: 200, result: { postcode: 5 } }),
      ).lookup("LS1 1AA"),
    ).toEqual({ status: "unavailable" });
    const failing = vi.fn(async () => {
      throw new Error("network");
    });
    expect(await new PostcodesIoLookupService(failing).lookup("LS1 1AA")).toEqual({
      status: "unavailable",
    });
  });

  it("never sends anything that is not a postcode", async () => {
    const fetchImpl = respond(200, {});
    expect(
      await new PostcodesIoLookupService(fetchImpl).lookup("../../admin?x=1"),
    ).toEqual({ status: "not_found" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("lookupPostcodeForUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(consumeRateLimits).mockResolvedValue(true);
    setPostcodeLookupForTests(new MockPostcodeLookupService());
  });

  it("validates the format before spending the rate limit", async () => {
    for (const raw of ["", "hello", "LS1", 42, null, "x".repeat(30)]) {
      expect(await lookupPostcodeForUser(PROFILE, raw)).toEqual({ status: "invalid" });
    }
    expect(consumeRateLimits).not.toHaveBeenCalled();
  });

  it("rate limits per user", async () => {
    vi.mocked(consumeRateLimits).mockResolvedValueOnce(false);
    expect(await lookupPostcodeForUser(PROFILE, "LS1 1AA")).toEqual({
      status: "rate_limited",
    });
    expect(consumeRateLimits).toHaveBeenCalledWith(
      "postcode_lookup",
      postcodeLookupLimits(PROFILE),
    );
  });

  it("normalises, caches found results under the normalised key", async () => {
    expect(await lookupPostcodeForUser(PROFILE, " ls11aa ")).toMatchObject({
      status: "found",
      location: { postcode: "LS1 1AA", adminDistrict: "Leeds" },
    });
    expect(vi.mocked(cached).mock.calls[0][0]).toBe("postcode:uk:LS1 1AA");
  });

  it("passes not-found and outages through without caching them", async () => {
    const redisStore = new Map<string, unknown>();
    vi.mocked(cached).mockImplementation(async (key, _ttl, compute) => {
      if (redisStore.has(key)) return redisStore.get(key) as never;
      const value = await compute();
      redisStore.set(key, value);
      return value;
    });
    expect(await lookupPostcodeForUser(PROFILE, "ZZ1 1ZZ")).toEqual({
      status: "not_found",
    });
    expect(await lookupPostcodeForUser(PROFILE, "ZY1 1ZZ")).toEqual({
      status: "unavailable",
    });
    expect(redisStore.size).toBe(0);
  });
});
