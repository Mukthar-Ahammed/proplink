import Link from "next/link";
import { notFound } from "next/navigation";

import { InvestorSectionTitle } from "@/components/investor/InvestorUi";
import { Panel } from "@/components/portal/Detail";
import { Badge } from "@/components/ui/badge";
import { Role } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { getAgentReport } from "@/services/landlord/propertyReports";

import { reportFileAction } from "../actions";
import { ReportEditor, ReportFileUploader, type ReportDefaults } from "./ReportEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Agent — Property report", robots: { index: false } };

const KIND: Record<string, string> = {
  PHOTO: "Photo",
  FLOOR_PLAN: "Floor plan",
  EPC_CERTIFICATE: "EPC certificate",
  DOCUMENT: "Document",
};

const str = (value: number | string | bigint | null | undefined) =>
  value === null || value === undefined ? "" : String(value);
const pounds = (pence: bigint | null) =>
  pence === null ? "" : (Number(pence) / 100).toFixed(2).replace(/\.00$/, "");
const yesNo = (value: boolean | null) => (value === null ? "" : value ? "yes" : "no");

/**
 * The Agent's own property report (ADR-085). Open only after a completed
 * site visit or while holding the mandate; anyone else gets "not found".
 */
export default async function AgentReportPage({
  params,
}: {
  params: Promise<{ listingId: string }>;
}) {
  const session = await requirePageRole(Role.AGENT);
  const { listingId } = await params;
  const result = await getAgentReport(
    {
      profileId: session.user.authUserId,
      legacyUserId: session.user.id,
      role: session.user.role,
    },
    listingId,
  );
  if (!result.ok) notFound();
  const { listing, report, missing, askingPriceGBP } = result.data;
  const comparables = (purpose: "VALUATION" | "FORECAST") =>
    (report?.comparables ?? [])
      .filter((c) => c.purpose === purpose)
      .map((c) => ({
        description: c.description,
        price: pounds(c.priceGBP),
        soldOn: c.soldOn ? c.soldOn.toISOString().slice(0, 10) : "",
        source: c.source ?? "",
      }));
  const land = listing.propertyKind === "LAND";
  const conditions = Object.fromEntries(
    (report?.conditions ?? []).map((c) => [
      c.area,
      { rating: c.rating, note: c.note ?? "" },
    ]),
  );
  const defaults: ReportDefaults = {
    title: report?.title ?? "",
    description: report?.description ?? "",
    bedrooms: str(report?.bedrooms),
    bathrooms: str(report?.bathrooms),
    receptions: str(report?.receptions),
    floorAreaSqm: str(report?.floorAreaSqm),
    plotAreaSqm: str(report?.plotAreaSqm),
    tenure: str(report?.tenure),
    leaseYears: str(report?.leaseYears),
    epcRating: str(report?.epcRating),
    councilTaxBand: str(report?.councilTaxBand),
    yearBuilt: str(report?.yearBuilt),
    parking: yesNo(report?.parking ?? null),
    garden: yesNo(report?.garden ?? null),
    worksLow: pounds(report?.worksLowGBP ?? null),
    worksHigh: pounds(report?.worksHighGBP ?? null),
    worksNotes: report?.worksNotes ?? "",
    valueNow: pounds(report?.valueNowGBP ?? null),
    valueAfterWorks: pounds(report?.valueAfterWorksGBP ?? null),
    conditions,
    proposedPrice: pounds(report?.proposedPriceGBP ?? null),
    forecastSale: pounds(report?.forecastSaleGBP ?? null),
    targetFinishOn: report?.targetFinishOn
      ? report.targetFinishOn.toISOString().slice(0, 10)
      : "",
    budget: (report?.budget ?? []).map((b) => ({
      label: b.label,
      low: pounds(b.lowGBP),
      high: pounds(b.highGBP),
    })),
    comparables: {
      VALUATION: comparables("VALUATION"),
      FORECAST: comparables("FORECAST"),
    },
  };
  const version = report?.version ?? 0;
  const files = report?.files ?? [];

  return (
    <section className="space-y-6">
      <InvestorSectionTitle
        title="Property"
        tail="report"
        description={`${listing.title} · ${[listing.city, listing.district].filter(Boolean).join(", ")}. Your detailed findings after the visit. The landlord sees each version you submit; once you hold the mandate, investors see it too (never your valuation).`}
        action={
          <Link
            href={`/agent/marketplace/${listing.id}`}
            className="text-sm font-semibold text-accent hover:text-accent-strong"
          >
            Back to the listing
          </Link>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        {version > 0 ? (
          <Badge tone="success">Version {version} sent to the landlord</Badge>
        ) : (
          <Badge tone="warning">Not submitted yet</Badge>
        )}
        {report?.submittedAt && (
          <span className="text-sm text-muted">
            Changes you save stay private until you send them.
          </span>
        )}
      </div>

      {missing.length > 0 && (
        <Panel title="Still needed before you submit" tone="attention">
          <ul
            className="list-inside list-disc text-sm text-body"
            data-testid="report-missing"
          >
            {missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Photos, floor plans and documents">
        <div className="space-y-4">
          <ReportFileUploader listingId={listing.id} />
          {files.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {files.map((file, index) => (
                <li
                  key={file.fileId}
                  className="space-y-2 rounded-2xl border border-line bg-white p-3"
                >
                  {file.kind === "PHOTO" && file.url ? (
                    // eslint-disable-next-line @next/next/no-img-element -- signed private URL
                    <img
                      src={file.url}
                      alt={file.label ?? `Photo ${index + 1}`}
                      className="aspect-[4/3] w-full rounded-xl object-cover"
                    />
                  ) : (
                    <a
                      href={file.url ?? "#"}
                      className="block text-sm text-accent underline"
                      rel="noopener noreferrer"
                    >
                      {KIND[file.kind]}
                    </a>
                  )}
                  <p className="text-xs text-muted">
                    {KIND[file.kind]}
                    {file.label ? ` · ${file.label}` : ""}
                    {file.isCover ? " · Cover" : ""}
                  </p>
                  <form action={reportFileAction} className="flex flex-wrap gap-2">
                    <input type="hidden" name="listingId" value={listing.id} />
                    <input type="hidden" name="fileId" value={file.fileId} />
                    {file.kind === "PHOTO" && !file.isCover && (
                      <button
                        name="intent"
                        value="cover"
                        className="text-xs font-semibold text-accent"
                      >
                        Make cover
                      </button>
                    )}
                    <button
                      name="intent"
                      value="up"
                      className="text-xs font-semibold text-accent"
                      aria-label="Move earlier"
                    >
                      ↑
                    </button>
                    <button
                      name="intent"
                      value="down"
                      className="text-xs font-semibold text-accent"
                      aria-label="Move later"
                    >
                      ↓
                    </button>
                    <button
                      name="intent"
                      value="remove"
                      className="text-xs font-semibold text-danger"
                    >
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      <ReportEditor
        key={report?.updatedAt.toISOString() ?? "new"}
        listingId={listing.id}
        land={land}
        defaults={defaults}
        submittedVersion={version}
        askingPrice={
          askingPriceGBP === null
            ? null
            : `£${(askingPriceGBP / BigInt(100)).toLocaleString("en-GB")}`
        }
      />
    </section>
  );
}
