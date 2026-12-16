/**
 * The platform fee (Brief v3.0 §4 step 13, §8; ADR-098): 1 percent of net
 * profit, deducted by the Solicitor at settlement while PLATFORM_FEE_ENABLED
 * is on. Pure, so the agreement view and settlement share it.
 */

const ZERO = BigInt(0);

export const PLATFORM_FEE_BASIS_POINTS = 100;

/** The platform fee on a net result, rounded down to the penny; none on a loss. */
export function platformFeeFor(netProfitGBP: bigint, basisPoints: number): bigint {
  if (netProfitGBP <= ZERO) return ZERO;
  return (netProfitGBP * BigInt(basisPoints)) / BigInt(10000);
}

/**
 * The Agent's sales fee (Brief §8; ADR-101): a percentage of the sale price,
 * rounded down to the penny, or a fixed sum, as fixed in the signed project
 * agreement. None when the agreement fixes none.
 */
export function agentSalesFeeFor(
  salePriceGBP: bigint,
  fee: { basisPoints: number | null; fixedGBP: bigint | null } | null,
): bigint {
  if (!fee) return ZERO;
  if (fee.basisPoints !== null)
    return (salePriceGBP * BigInt(fee.basisPoints)) / BigInt(10000);
  return fee.fixedGBP ?? ZERO;
}

/**
 * The settlement order of Brief §4 step 13 (pure): sale price, less the
 * Landlord's agreed price (returned first) and the costs (works, the Agent's
 * sales fee, legal), gives net profit; the platform fee comes off a profit;
 * the rest is shared under the signed agreement.
 */
export function settlementFigures(input: {
  salePriceGBP: bigint;
  landlordPriceGBP: bigint;
  totalCostsGBP: bigint;
  /** ADR-101: the Agent's sales fee, paid before net profit (default none). */
  agentFeeGBP?: bigint;
  feeBasisPoints: number | null;
}) {
  const netProfitGBP =
    input.salePriceGBP -
    input.landlordPriceGBP -
    input.totalCostsGBP -
    (input.agentFeeGBP ?? ZERO);
  const platformFeeGBP =
    input.feeBasisPoints === null
      ? ZERO
      : platformFeeFor(netProfitGBP, input.feeBasisPoints);
  return {
    netProfitGBP,
    platformFeeGBP,
    toShareGBP: netProfitGBP > ZERO ? netProfitGBP - platformFeeGBP : netProfitGBP,
  };
}
