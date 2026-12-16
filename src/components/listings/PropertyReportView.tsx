import { FactList, Panel } from "@/components/portal/Detail";
import { Badge } from "@/components/ui/badge";

/** Brief §4 step 5; the same words as FORECAST_LABEL in the report service. */
const FORECAST_LABEL = "Forecasts are estimates, not promises.";

/**
 * An Agent's submitted property report (ADR-085), as investors and the
 * Landlord see it. Server-rendered; photo and document URLs are short-lived
 * signed links made by the service for this viewer. The valuation block
 * appears only when the caller passes one (the Landlord; never investors).
 */

export type ReportCondition = { area: string; rating: string; note: string | null };

export type PropertyReportViewData = {
  title: string;
  description: string;
  agencyName: string;
  submittedAt: Date;
  visitedAt: string | null;
  version: number;
  facts: {
    bedrooms: number | null;
    bathrooms: number | null;
    receptions: number | null;
    floorAreaSqm: number | null;
    plotAreaSqm: number | null;
    tenure: string | null;
    leaseYears: number | null;
    epcRating: string | null;
    councilTaxBand: string | null;
    yearBuilt: number | null;
    parking: boolean | null;
    garden: boolean | null;
  };
  conditions: ReportCondition[];
  works: { lowGBP: string | null; highGBP: string | null; notes: string | null };
  photos: { url: string; label: string | null }[];
  floorPlans: string[];
  documents: { url: string; label: string | null }[];
  hiddenDocumentCount?: number;
  valuation?: { nowGBP: string | null; afterWorksGBP: string | null };
  /** ADR-093: the Landlord only. */
  price?: { proposedGBP: string | null };
  valuationComparables?: Comparable[];
  /** ADR-093 future vision: investors and the Landlord. */
  futureVision?: {
    budget: { label: string; lowGBP: string; highGBP: string }[];
    targetFinishOn: string | null;
    forecastSaleGBP: string | null;
    comparables: Comparable[];
  };
  /** ADR-111: AI "after" pictures, watermarked in their pixels too. */
  illustrations?: { beforeUrl: string; afterUrl: string; brief: string | null }[];
};

/** The same words as ILLUSTRATIVE_LABEL in the illustrations service. */
const ILLUSTRATIVE_LABEL =
  "Illustrative only: an AI-generated picture of how this could look after the works. It is not the property today and not a promise.";

type Comparable = {
  description: string;
  priceGBP: string;
  soldOn: string | null;
  source: string | null;
};

function ComparableList({ rows, testId }: { rows: Comparable[]; testId: string }) {
  return (
    <ul className="divide-y divide-line text-sm" data-testid={testId}>
      {rows.map((row, index) => (
        <li key={index} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
          <span className="text-body">
            {row.description}
            {row.source && <span className="text-muted"> · {row.source}</span>}
          </span>
          <span className="font-semibold text-primary">
            {pounds(row.priceGBP)}
            {row.soldOn && (
              <span className="font-normal text-muted"> sold {day(row.soldOn)}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

const AREA: Record<string, string> = {
  ROOF: "Roof",
  STRUCTURE: "Walls and structure",
  DAMP: "Damp",
  WINDOWS: "Windows and doors",
  ELECTRICS: "Electrics",
  HEATING_PLUMBING: "Heating and plumbing",
  KITCHEN: "Kitchen",
  BATHROOM: "Bathroom",
  EXTERIOR: "Outside and grounds",
};
const RATING_TONE: Record<string, "success" | "default" | "warning" | "danger"> = {
  GOOD: "success",
  FAIR: "default",
  POOR: "warning",
  URGENT: "danger",
};
const TENURE: Record<string, string> = {
  FREEHOLD: "Freehold",
  LEASEHOLD: "Leasehold",
  SHARE_OF_FREEHOLD: "Share of freehold",
  UNKNOWN: "Not known",
};

const pounds = (pence: string | null) =>
  pence === null
    ? null
    : new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
        maximumFractionDigits: 0,
      }).format(Number(BigInt(pence) / BigInt(100)));

const day = (value: Date | string | null) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "Europe/London",
      }).format(new Date(value))
    : null;

const yesNo = (value: boolean | null) => (value === null ? null : value ? "Yes" : "No");

export function PropertyReportView({ report }: { report: PropertyReportViewData }) {
  const f = report.facts;
  const works =
    report.works.lowGBP !== null && report.works.highGBP !== null
      ? `${pounds(report.works.lowGBP)} – ${pounds(report.works.highGBP)}`
      : null;
  const visited = day(report.visitedAt);
  return (
    <div className="space-y-6" data-testid="agent-report">
      <Panel
        title={report.title}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Badge tone="success">✓ Verified by {report.agencyName}</Badge>
            <span className="text-sm text-muted">
              {visited ? `Site visit ${visited} · ` : ""}report version {report.version},
              dated {day(report.submittedAt)}
            </span>
          </span>
        }
      >
        {report.photos.length > 0 && (
          <ul className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {report.photos.map((photo, index) => (
              <li
                key={photo.url}
                className={index === 0 ? "col-span-2 row-span-2" : undefined}
              >
                <figure className="overflow-hidden rounded-2xl border border-line bg-surface">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed private URL */}
                  <img
                    src={photo.url}
                    alt={photo.label ?? `Property photo ${index + 1}`}
                    className="aspect-[4/3] w-full object-cover"
                  />
                  {photo.label && (
                    <figcaption className="px-3 py-1.5 text-xs text-muted">
                      {photo.label}
                    </figcaption>
                  )}
                </figure>
              </li>
            ))}
          </ul>
        )}
        <FactList
          columns={3}
          testId="report-facts"
          items={[
            { label: "Bedrooms", value: f.bedrooms },
            { label: "Bathrooms", value: f.bathrooms },
            { label: "Reception rooms", value: f.receptions },
            {
              label: "Floor area",
              value: f.floorAreaSqm ? `${f.floorAreaSqm} m²` : null,
            },
            { label: "Plot", value: f.plotAreaSqm ? `${f.plotAreaSqm} m²` : null },
            {
              label: "Tenure",
              value: f.tenure
                ? `${TENURE[f.tenure] ?? f.tenure}${f.leaseYears ? ` (${f.leaseYears} years left)` : ""}`
                : null,
            },
            { label: "EPC rating", value: f.epcRating ?? "Not provided" },
            { label: "Council tax band", value: f.councilTaxBand },
            { label: "Built (approx.)", value: f.yearBuilt },
            { label: "Parking", value: yesNo(f.parking) },
            { label: "Garden", value: yesNo(f.garden) },
          ].filter((item) => item.value !== null && item.value !== undefined)}
        />
        <p className="mt-6 text-sm leading-relaxed whitespace-pre-line text-body">
          {report.description}
        </p>
      </Panel>

      <Panel
        title="Condition"
        description="The agent's rating of each part after the visit."
      >
        <ul className="divide-y divide-line" data-testid="report-conditions">
          {report.conditions.map((c) => (
            <li key={c.area} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3">
              <span className="w-44 shrink-0 text-sm font-semibold text-primary">
                {AREA[c.area] ?? c.area}
              </span>
              <Badge tone={RATING_TONE[c.rating] ?? "default"}>
                {c.rating.charAt(0) + c.rating.slice(1).toLowerCase()}
              </Badge>
              {c.note && <span className="text-sm text-body">{c.note}</span>}
            </li>
          ))}
        </ul>
        {works && (
          <p className="mt-4 text-sm text-body" data-testid="report-works">
            <span className="font-semibold text-primary">Works estimate: {works}</span>
            {report.works.notes && (
              <span className="mt-1 block whitespace-pre-line text-muted">
                {report.works.notes}
              </span>
            )}
          </p>
        )}
      </Panel>

      {report.valuation &&
        (report.valuation.nowGBP !== null || report.valuation.afterWorksGBP !== null) && (
          <Panel
            title="Agent's valuation"
            description="Private to you and PropLink. Investors never see it."
            tone="muted"
          >
            <FactList
              testId="report-valuation"
              items={[
                { label: "Value now", value: pounds(report.valuation.nowGBP) ?? "—" },
                {
                  label: "Value after works",
                  value: pounds(report.valuation.afterWorksGBP) ?? "—",
                },
              ]}
            />
          </Panel>
        )}

      {report.futureVision &&
        (report.futureVision.budget.length > 0 ||
          report.futureVision.forecastSaleGBP !== null) && (
          <Panel
            title="Future vision"
            description="The agent's plan for the property: budget, timing and the forecast sale value."
            testId="report-future-vision"
          >
            <p className="mb-4 rounded-2xl border border-warning/30 bg-warning/5 p-3 text-sm font-semibold text-body">
              {FORECAST_LABEL}
            </p>
            <FactList
              items={[
                {
                  label: "Forecast sale value",
                  value: pounds(report.futureVision.forecastSaleGBP) ?? "—",
                },
                {
                  label: "Target finish",
                  value: day(report.futureVision.targetFinishOn) ?? "—",
                },
              ]}
            />
            {report.futureVision.budget.length > 0 && (
              <div className="mt-5">
                <p className="mb-1 text-sm font-semibold text-primary">Budget</p>
                <ul className="divide-y divide-line text-sm" data-testid="report-budget">
                  {report.futureVision.budget.map((item, index) => (
                    <li key={index} className="flex justify-between gap-4 py-2">
                      <span className="text-body">{item.label}</span>
                      <span className="font-semibold text-primary">
                        {pounds(item.lowGBP)} – {pounds(item.highGBP)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {report.futureVision.comparables.length > 0 && (
              <div className="mt-5">
                <p className="mb-1 text-sm font-semibold text-primary">
                  Comparable sales behind the forecast
                </p>
                <ComparableList
                  rows={report.futureVision.comparables}
                  testId="report-forecast-comparables"
                />
              </div>
            )}
          </Panel>
        )}

      {report.illustrations && report.illustrations.length > 0 && (
        <Panel
          title="Before and after (illustrative)"
          description="Pictures the agent made with AI to show the plan."
          testId="report-illustrations"
        >
          <p className="mb-4 rounded-2xl border border-warning/30 bg-warning/5 p-3 text-sm font-semibold text-body">
            {ILLUSTRATIVE_LABEL}
          </p>
          <ul className="space-y-5">
            {report.illustrations.map((pair, index) => (
              <li key={pair.afterUrl} className="grid gap-3 sm:grid-cols-2">
                <figure className="overflow-hidden rounded-2xl border border-line bg-surface">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed private URL */}
                  <img
                    src={pair.beforeUrl}
                    alt={`Before ${index + 1}: the agent's photo`}
                    className="aspect-[4/3] w-full object-cover"
                  />
                  <figcaption className="px-3 py-1.5 text-xs text-muted">
                    Before: the agent&apos;s photo
                  </figcaption>
                </figure>
                <figure className="overflow-hidden rounded-2xl border border-warning/40 bg-surface">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed private URL */}
                  <img
                    src={pair.afterUrl}
                    alt={`After ${index + 1}: illustrative AI picture, not the property`}
                    className="aspect-[4/3] w-full object-cover"
                  />
                  <figcaption className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs text-muted">
                    <Badge tone="warning">Illustrative</Badge>
                    {pair.brief ? `After: ${pair.brief}` : "After the planned works"}
                  </figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {report.valuationComparables && report.valuationComparables.length > 0 && (
        <Panel
          title="Comparable sales behind the valuation"
          description="Private to you and PropLink."
          tone="muted"
        >
          <ComparableList
            rows={report.valuationComparables}
            testId="report-valuation-comparables"
          />
          {report.price?.proposedGBP && (
            <p className="mt-4 text-sm text-body">
              Price the agent asks you to agree:{" "}
              <strong>{pounds(report.price.proposedGBP)}</strong>. Agree it on the Price
              tab.
            </p>
          )}
        </Panel>
      )}

      {(report.floorPlans.length > 0 ||
        report.documents.length > 0 ||
        (report.hiddenDocumentCount ?? 0) > 0) && (
        <Panel title="Floor plans and documents">
          <ul className="space-y-1 text-sm">
            {report.floorPlans.map((url, index) => (
              <li key={url}>
                <a href={url} className="text-accent underline" rel="noopener noreferrer">
                  Floor plan {index + 1}
                </a>
              </li>
            ))}
            {report.documents.map((doc, index) => (
              <li key={doc.url}>
                <a
                  href={doc.url}
                  className="text-accent underline"
                  rel="noopener noreferrer"
                >
                  {doc.label ?? `Document ${index + 1}`}
                </a>
              </li>
            ))}
          </ul>
          {(report.hiddenDocumentCount ?? 0) > 0 && (
            <p className="mt-2 text-sm text-muted">
              {report.hiddenDocumentCount} more document
              {report.hiddenDocumentCount === 1 ? "" : "s"} once your identity check is
              approved.
            </p>
          )}
        </Panel>
      )}
    </div>
  );
}
