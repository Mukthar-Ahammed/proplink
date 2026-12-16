/**
 * Postcode → location lookup (ADR-083). Gives the area a postcode belongs to;
 * it never returns a street address (that needs a paid provider, OD-35).
 */
export interface PostcodeLocation {
  /** Normalised, e.g. "LS1 1AA". */
  postcode: string;
  /** Local authority district, e.g. "Leeds". Used as the town when none is typed. */
  adminDistrict: string | null;
  /** English region, or the nation for Scotland, Wales and Northern Ireland. */
  region: string | null;
  latitude: number | null;
  longitude: number | null;
}

export type PostcodeLookupResult =
  | { status: "found"; location: PostcodeLocation }
  | { status: "not_found" }
  | { status: "unavailable" };

export interface PostcodeLookupService {
  readonly name: "mock" | "postcodes_io";
  /** `postcode` is already validated and normalised by the caller. */
  lookup(postcode: string): Promise<PostcodeLookupResult>;
}
