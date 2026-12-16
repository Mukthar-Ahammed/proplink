import "server-only";

import {
  InvestorProjectStatus,
  LedgerEntryType,
  PledgeState,
  ProjectSaleStatus,
} from "@/generated/prisma/enums";
import { isFinancialPromotionsReviewed } from "@/env";
import { db } from "@/lib/db";

/**
 * Co-Investor expected versus actual returns (ADR-104; Brief §5). For each
 * project the investor put money into: what was forecast and what the
 * settlement ledger actually paid. Forecasts are labelled as forecasts and,
 * like every expected figure, shown only when FINANCIAL_PROMOTIONS_REVIEWED
 * is true (OD-07); actual figures always show once settled.
 */

export type ReturnRow = {
  projectId: string;
  title: string;
  status: InvestorProjectStatus;
  investedGBP: bigint;
  /** Null when forecasts are hidden or the project gave none. */
  forecastProfitGBP: bigint | null;
  forecastMonths: number | null;
  /** Null until settlement records the investor's ledger lines. */
  actualProfitGBP: bigint | null;
  actualMonths: number | null;
};

const MONTH_MS = 30.44 * 86_400_000;

export async function coInvestorReturns(profileId: string): Promise<ReturnRow[]> {
  const showForecast = isFinancialPromotionsReviewed();
  const projects = await db.investorProject.findMany({
    where: {
      pledges: {
        some: {
          investorId: profileId,
          status: {
            in: [PledgeState.PLEDGED, PledgeState.BINDING, PledgeState.RELEASED],
          },
        },
      },
    },
    select: {
      id: true,
      title: true,
      status: true,
      capitalRequiredGBP: true,
      expectedProfitGBP: true,
      expectedMonths: true,
      publishedAt: true,
      pledges: {
        where: {
          investorId: profileId,
          status: {
            in: [PledgeState.PLEDGED, PledgeState.BINDING, PledgeState.RELEASED],
          },
        },
        select: { amountGBP: true },
      },
      sale: { select: { status: true, soldOn: true } },
      ledger: {
        where: { partyId: profileId },
        select: { entryType: true, amountGBP: true },
      },
    },
    orderBy: { publishedAt: "desc" },
    take: 50,
  });
  return projects.map((project) => {
    const invested = project.pledges.reduce((sum, row) => sum + row.amountGBP, BigInt(0));
    // Forecast: the project's expected profit in proportion to this stake.
    const forecastProfitGBP =
      showForecast && project.expectedProfitGBP !== null && project.capitalRequiredGBP > 0
        ? (project.expectedProfitGBP * invested) / project.capitalRequiredGBP
        : null;
    const settled = project.ledger.length > 0;
    const actualProfitGBP = settled
      ? project.ledger.reduce((sum, row) => {
          // Loss shares are stored negative; capital returned is not profit.
          return row.entryType === LedgerEntryType.CAPITAL_RETURN
            ? sum
            : sum + row.amountGBP;
        }, BigInt(0))
      : null;
    const soldOn =
      project.sale?.status === ProjectSaleStatus.CONFIRMED ? project.sale.soldOn : null;
    return {
      projectId: project.id,
      title: project.title,
      status: project.status,
      investedGBP: invested,
      forecastProfitGBP,
      forecastMonths: showForecast ? project.expectedMonths : null,
      actualProfitGBP,
      actualMonths: soldOn
        ? Math.max(
            1,
            Math.round((soldOn.getTime() - project.publishedAt.getTime()) / MONTH_MS),
          )
        : null,
    };
  });
}
