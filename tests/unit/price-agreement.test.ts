import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import {
  gapBasisPoints,
  gapExceeds,
  missingForPriceAgreement,
  missingForPublishing,
} from "@/services/landlord/priceAgreement";
import type { ReportSnapshot } from "@/services/landlord/propertyReports";

const pounds = (value: number) => BigInt(value * 100);

describe("valuation gap (brief §4 step 4, ADR-093)", () => {
  it("measures the gap against the asking price, as in the brief's example", () => {
    // Asks £200,000, valued at £160,000: gap £40,000, 20 percent.
    expect(gapBasisPoints(pounds(200_000), pounds(160_000))).toBe(2000);
    // Valued above the asking price counts too.
    expect(gapBasisPoints(pounds(200_000), pounds(230_000))).toBe(1500);
    expect(gapBasisPoints(pounds(200_000), pounds(200_000))).toBe(0);
  });

  it("rounds to the nearest hundredth of a percent", () => {
    // £1 on £300,000 is 0.000333%: rounds to 0.
    expect(gapBasisPoints(pounds(300_000), pounds(299_999))).toBe(0);
    // £100,000 vs £66,667: 33.333% -> 3333.
    expect(gapBasisPoints(pounds(100_000), pounds(66_667))).toBe(3333);
  });

  it("fires only when the gap is more than the threshold", () => {
    expect(gapExceeds(1000, 1000)).toBe(false);
    expect(gapExceeds(1001, 1000)).toBe(true);
    expect(gapExceeds(999, 1000)).toBe(false);
  });

  it("never divides by a zero asking price", () => {
    expect(gapBasisPoints(BigInt(0), pounds(100))).toBe(0);
  });
});

const base: ReportSnapshot = {
  title: "t",
  description: "d",
  descriptionSource: null,
  facts: {
    bedrooms: null,
    bathrooms: null,
    receptions: null,
    floorAreaSqm: null,
    plotAreaSqm: null,
    tenure: null,
    leaseYears: null,
    epcRating: null,
    councilTaxBand: null,
    yearBuilt: null,
    parking: null,
    garden: null,
  },
  conditions: [],
  works: { lowGBP: null, highGBP: null, notes: null },
  valuation: { nowGBP: null, afterWorksGBP: null },
  files: [],
  visitedAt: null,
};

describe("what the report needs (ADR-093)", () => {
  it("lists what blocks the price agreement, including reports from before ADR-093", () => {
    expect(missingForPriceAgreement(base)).toEqual([
      "Valuation today",
      "Price to agree with the landlord",
      "At least one comparable sale for the valuation",
    ]);
    expect(
      missingForPriceAgreement({
        ...base,
        valuation: { nowGBP: "1600000", afterWorksGBP: null },
        price: { proposedGBP: "1600000" },
        valuationComparables: [
          { description: "Nearby", priceGBP: "1500000", soldOn: null, source: null },
        ],
      }),
    ).toEqual([]);
  });

  it("lists what blocks publishing: the future vision", () => {
    expect(missingForPublishing(base)).toEqual([
      "Itemised budget",
      "Target finish date",
      "Forecast sale value",
      "At least one comparable sale for the forecast",
    ]);
    expect(
      missingForPublishing({
        ...base,
        futureVision: {
          budget: [{ label: "Kitchen", lowGBP: "100", highGBP: "200" }],
          targetFinishOn: "2027-06-30",
          forecastSaleGBP: "25000000",
          comparables: [
            {
              description: "Refurbished",
              priceGBP: "24000000",
              soldOn: null,
              source: null,
            },
          ],
        },
      }),
    ).toEqual([]);
  });
});
