import { z } from "zod";

import type {
  PostcodeLookupResult,
  PostcodeLookupService,
} from "@/services/maps/postcodeLookupTypes";

/**
 * postcodes.io (ADR-083): free, keyless, Open Government Licence data
 * (ONS Postcode Directory). Called only from the server, to a fixed host,
 * with a short timeout and no redirects; the response is schema-checked.
 * Only the postcode is sent — nothing about the user or the listing.
 */
export const POSTCODES_IO_BASE = "https://api.postcodes.io/postcodes/";
const TIMEOUT_MS = 3000;

const text = z.string().trim().min(1).max(100).nullish();
const coordinate = z.number().finite().nullish();

const responseSchema = z.object({
  status: z.literal(200),
  result: z.object({
    postcode: z.string().max(10),
    admin_district: text,
    region: text,
    country: text,
    latitude: coordinate,
    longitude: coordinate,
  }),
});

export class PostcodesIoLookupService implements PostcodeLookupService {
  readonly name = "postcodes_io" as const;

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async lookup(postcode: string): Promise<PostcodeLookupResult> {
    const compact = postcode.replace(/\s+/g, "");
    // The caller validated the format, so this is letters and digits only.
    if (!/^[A-Z0-9]{5,7}$/.test(compact)) return { status: "not_found" };
    let response: Response;
    try {
      response = await this.fetchImpl(`${POSTCODES_IO_BASE}${compact}`, {
        headers: { Accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { status: "unavailable" };
    }
    if (response.status === 404) return { status: "not_found" };
    if (!response.ok) return { status: "unavailable" };
    const parsed = responseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) return { status: "unavailable" };
    const result = parsed.data.result;
    const hasPoint = result.latitude != null && result.longitude != null;
    return {
      status: "found",
      location: {
        postcode: result.postcode.toUpperCase(),
        adminDistrict: result.admin_district ?? null,
        region: result.region ?? result.country ?? null,
        latitude: hasPoint ? result.latitude! : null,
        longitude: hasPoint ? result.longitude! : null,
      },
    };
  }
}
