import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import { formatPence } from "@/services/landlord/marketplace";
import { listValuationGapAlerts } from "@/services/landlord/priceAgreement";

import { ReviewGapForm } from "./ReviewForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Valuation gaps | PropLink" };

const RICS = {
  WANTED: "Landlord wants an independent RICS valuation",
  DECLINED: "Landlord declined an independent valuation",
} as const;

const percent = (basisPoints: number) =>
  `${(basisPoints / 100).toLocaleString("en-GB", { maximumFractionDigits: 1 })}%`;

/**
 * Brief v3.0 §4 step 4 (ADR-093): an agent's valuation and the landlord's
 * asking price differ by more than the threshold in Platform settings. The
 * landlord is offered an independent RICS valuation; arranging it happens
 * outside PropLink, and nothing is paid in the app.
 */
export default async function AdminValuationGapsPage() {
  await requireAdminPagePermission("LISTING_MODERATION");
  const [open, reviewed] = await Promise.all([
    listValuationGapAlerts({ open: true }),
    listValuationGapAlerts({ open: false }),
  ]);
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Valuation gaps"
        description="An agent's valuation is far from the landlord's asking price. The landlord is offered an independent RICS valuation; arrange it outside PropLink if they want one, then mark the alert as reviewed."
        badge={
          open.length > 0
            ? { label: `${open.length} open`, tone: "danger" }
            : { label: "All clear", tone: "success" }
        }
      />
      <Card>
        <CardTitle>Open</CardTitle>
        <CardBody>
          {open.length === 0 ? (
            <p className="text-sm text-muted">No open alerts.</p>
          ) : (
            <ul className="divide-y divide-line">
              {open.map((alert) => (
                <li key={alert.id} className="space-y-3 py-4" data-testid="gap-row">
                  <p className="font-semibold text-primary">
                    {alert.listing.title}
                    {alert.listing.city ? ` · ${alert.listing.city}` : ""}
                  </p>
                  <p className="text-sm text-body">
                    Asking {formatPence(alert.askingPriceGBP)} · valuation{" "}
                    {formatPence(alert.valuationGBP)} by{" "}
                    {alert.report.report.agent.name ?? "an agent"} (report version{" "}
                    {alert.reportVersion}) · gap{" "}
                    <strong>{percent(alert.gapBasisPoints)}</strong> (threshold{" "}
                    {percent(alert.thresholdBasisPoints)}) · raised{" "}
                    {formatLondon(alert.createdAt)}
                  </p>
                  <p className="text-sm text-muted">
                    {alert.ricsResponse
                      ? `${RICS[alert.ricsResponse]} (${formatLondon(alert.respondedAt!)})`
                      : "The landlord hasn't answered the RICS offer yet."}
                  </p>
                  <ReviewGapForm alertId={alert.id} />
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Reviewed</CardTitle>
        <CardBody>
          {reviewed.length === 0 ? (
            <p className="text-sm text-muted">None yet.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {reviewed.map((alert) => (
                <li key={alert.id} className="py-3">
                  <span className="font-semibold text-primary">
                    {alert.listing.title}
                  </span>{" "}
                  · gap {percent(alert.gapBasisPoints)} ·{" "}
                  {alert.ricsResponse ? RICS[alert.ricsResponse] : "no RICS answer"} ·
                  reviewed {formatLondon(alert.reviewedAt!)}
                  {alert.reviewNote ? ` · ${alert.reviewNote}` : ""}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
