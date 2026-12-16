import { Panel } from "@/components/portal/Detail";
import { coInvestorReturns } from "@/services/reputation/returns";
import { formatPounds } from "@/services/projects/shares";

/**
 * Expected versus actual returns for the investor's projects (ADR-104;
 * Brief §5). Forecasts are labelled and appear only where expected figures
 * may be shown (OD-07); actual figures come from the settlement ledger.
 */
export async function ReturnsPanel({ profileId }: { profileId: string }) {
  const rows = await coInvestorReturns(profileId);
  if (rows.length === 0) return null;
  return (
    <Panel
      title="Expected and actual returns"
      description="Forecasts are estimates, not promises. Actual figures come from the Solicitor's settlement."
      testId="returns"
    >
      <div
        role="region"
        aria-label="Expected and actual returns"
        tabIndex={0}
        className="overflow-x-auto rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-2 pr-3 font-medium">Project</th>
              <th className="py-2 pr-3 font-medium">Invested</th>
              <th className="py-2 pr-3 font-medium">Forecast profit</th>
              <th className="py-2 pr-3 font-medium">Actual profit</th>
              <th className="py-2 font-medium">Months (forecast / actual)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.projectId}>
                <td className="py-2 pr-3 text-primary">{row.title}</td>
                <td className="py-2 pr-3">{formatPounds(row.investedGBP)}</td>
                <td className="py-2 pr-3">
                  {row.forecastProfitGBP !== null
                    ? `${formatPounds(row.forecastProfitGBP)} (forecast)`
                    : "—"}
                </td>
                <td className="py-2 pr-3" data-testid="returns-actual">
                  {row.actualProfitGBP !== null
                    ? formatPounds(row.actualProfitGBP)
                    : "Not settled yet"}
                </td>
                <td className="py-2">
                  {row.forecastMonths ?? "—"} / {row.actualMonths ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
