import { describe, expect, it } from "vitest";

import {
  agentSalesFeeFor,
  PLATFORM_FEE_BASIS_POINTS,
  platformFeeFor,
  settlementFigures,
} from "@/services/projects/platformFee";

const pounds = (value: number) => BigInt(Math.round(value * 100));

describe("platform fee (ADR-098, Brief §8)", () => {
  it("reproduces the brief's worked example exactly", () => {
    const figures = settlementFigures({
      salePriceGBP: pounds(250_000),
      landlordPriceGBP: pounds(160_000),
      // Refurbishment £25,000 + legal £6,875, and the Agent's 1.25% sales fee
      // (£3,125) paid before net profit (ADR-101).
      totalCostsGBP: pounds(25_000) + pounds(6_875),
      agentFeeGBP: agentSalesFeeFor(pounds(250_000), {
        basisPoints: 125,
        fixedGBP: null,
      }),
      feeBasisPoints: PLATFORM_FEE_BASIS_POINTS,
    });
    expect(figures).toEqual({
      netProfitGBP: pounds(55_000),
      platformFeeGBP: pounds(550),
      toShareGBP: pounds(54_450),
    });
  });

  it("takes nothing on a loss or a break-even, and nothing while switched off", () => {
    expect(platformFeeFor(pounds(-1000), 100)).toBe(BigInt(0));
    expect(platformFeeFor(BigInt(0), 100)).toBe(BigInt(0));
    const off = settlementFigures({
      salePriceGBP: pounds(250_000),
      landlordPriceGBP: pounds(160_000),
      totalCostsGBP: pounds(35_000),
      feeBasisPoints: null,
    });
    expect(off).toMatchObject({ platformFeeGBP: BigInt(0), toShareGBP: pounds(55_000) });
    const loss = settlementFigures({
      salePriceGBP: pounds(150_000),
      landlordPriceGBP: pounds(160_000),
      totalCostsGBP: pounds(5_000),
      feeBasisPoints: 100,
    });
    expect(loss).toEqual({
      netProfitGBP: pounds(-15_000),
      platformFeeGBP: BigInt(0),
      toShareGBP: pounds(-15_000),
    });
  });

  it("rounds down to the penny", () => {
    // 1% of £123.45 is 123.45p: the fee is 123p.
    expect(platformFeeFor(BigInt(12_345), 100)).toBe(BigInt(123));
  });
});

describe("Agent's sales fee (ADR-101, Brief §8)", () => {
  it("is a percentage of the sale price rounded down, a fixed sum, or nothing", () => {
    expect(agentSalesFeeFor(pounds(250_000), { basisPoints: 125, fixedGBP: null })).toBe(
      pounds(3_125),
    );
    expect(
      agentSalesFeeFor(BigInt(20_333_333), { basisPoints: 125, fixedGBP: null }),
    ).toBe(BigInt(254_166));
    expect(
      agentSalesFeeFor(pounds(250_000), { basisPoints: null, fixedGBP: pounds(4_000) }),
    ).toBe(pounds(4_000));
    expect(agentSalesFeeFor(pounds(250_000), null)).toBe(BigInt(0));
  });
});
