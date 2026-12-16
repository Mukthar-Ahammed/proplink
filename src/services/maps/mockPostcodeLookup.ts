import type {
  PostcodeLocation,
  PostcodeLookupResult,
  PostcodeLookupService,
} from "@/services/maps/postcodeLookupTypes";

const KNOWN: Record<string, Omit<PostcodeLocation, "postcode">> = {
  "LS1 1AA": {
    adminDistrict: "Leeds",
    region: "Yorkshire and The Humber",
    latitude: 53.7997,
    longitude: -1.5492,
  },
  "M1 1AE": {
    adminDistrict: "Manchester",
    region: "North West",
    latitude: 53.4794,
    longitude: -2.2453,
  },
  "SW1A 1AA": {
    adminDistrict: "Westminster",
    region: "London",
    latitude: 51.501,
    longitude: -0.1416,
  },
  "B33 8TH": {
    adminDistrict: "Birmingham",
    region: "West Midlands",
    latitude: 52.4862,
    longitude: -1.789,
  },
};

/**
 * Local development and tests (ADR-083): no network. Known postcodes return
 * real-looking areas, outward codes starting "ZZ" are "not found", "ZY"
 * simulates an outage, and anything else returns a generic town.
 */
export class MockPostcodeLookupService implements PostcodeLookupService {
  readonly name = "mock" as const;

  async lookup(postcode: string): Promise<PostcodeLookupResult> {
    if (postcode.startsWith("ZZ")) return { status: "not_found" };
    if (postcode.startsWith("ZY")) return { status: "unavailable" };
    const known = KNOWN[postcode];
    return {
      status: "found",
      location: known
        ? { postcode, ...known }
        : {
            postcode,
            adminDistrict: "Mocktown",
            region: "England",
            latitude: 52.5,
            longitude: -1.5,
          },
    };
  }
}
