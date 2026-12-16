"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";

import { BUTTON, INPUT, LABEL, SECONDARY } from "@/app/landlord/listings/ui";

import { attachReportFileAction, saveReportAction, type ReportState } from "../actions";

const IDLE: ReportState = { kind: "idle" };

export type ReportDefaults = {
  title: string;
  description: string;
  bedrooms: string;
  bathrooms: string;
  receptions: string;
  floorAreaSqm: string;
  plotAreaSqm: string;
  tenure: string;
  leaseYears: string;
  epcRating: string;
  councilTaxBand: string;
  yearBuilt: string;
  parking: string;
  garden: string;
  worksLow: string;
  worksHigh: string;
  worksNotes: string;
  valueNow: string;
  valueAfterWorks: string;
  conditions: Record<string, { rating: string; note: string }>;
  /** ADR-093 */
  proposedPrice: string;
  forecastSale: string;
  targetFinishOn: string;
  budget: { label: string; low: string; high: string }[];
  comparables: Record<
    "VALUATION" | "FORECAST",
    { description: string; price: string; soldOn: string; source: string }[]
  >;
};

/** Empty rows the editor offers (the service drops blank ones). */
export const BUDGET_ROWS = 8;
export const COMPARABLE_ROWS = 4;

const AREAS: [string, string][] = [
  ["ROOF", "Roof"],
  ["STRUCTURE", "Walls and structure"],
  ["DAMP", "Damp"],
  ["WINDOWS", "Windows and doors"],
  ["ELECTRICS", "Electrics"],
  ["HEATING_PLUMBING", "Heating and plumbing"],
  ["KITCHEN", "Kitchen"],
  ["BATHROOM", "Bathroom"],
  ["EXTERIOR", "Outside and grounds"],
];

function Field({
  name,
  label,
  defaultValue,
  hint,
  inputMode,
  max = 10,
}: {
  name: keyof ReportDefaults;
  label: string;
  defaultValue: string;
  hint?: string;
  inputMode?: "numeric" | "decimal";
  max?: number;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={name} className={LABEL}>
        {label}
      </label>
      <input
        id={name}
        name={name}
        defaultValue={defaultValue}
        inputMode={inputMode}
        maxLength={max}
        className={INPUT}
      />
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Select({
  name,
  label,
  defaultValue,
  options,
}: {
  name: keyof ReportDefaults;
  label: string;
  defaultValue: string;
  options: [string, string][];
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={name} className={LABEL}>
        {label}
      </label>
      <select id={name} name={name} defaultValue={defaultValue} className={INPUT}>
        <option value="">—</option>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

function BudgetRows({ rows }: { rows: ReportDefaults["budget"] }) {
  const padded = [
    ...rows,
    ...Array.from({ length: Math.max(0, BUDGET_ROWS - rows.length) }, () => ({
      label: "",
      low: "",
      high: "",
    })),
  ];
  return (
    <div className="space-y-2">
      <div className="hidden grid-cols-[1fr_9rem_9rem] gap-3 text-xs font-semibold text-muted sm:grid">
        <span>Item</span>
        <span>Low (£)</span>
        <span>High (£)</span>
      </div>
      {padded.map((row, i) => (
        <div key={i} className="grid gap-3 sm:grid-cols-[1fr_9rem_9rem]">
          <input
            name={`budget-${i}-label`}
            aria-label={`Budget item ${i + 1}`}
            defaultValue={row.label}
            maxLength={120}
            placeholder={i === 0 ? "e.g. New kitchen" : ""}
            className={INPUT}
          />
          <input
            name={`budget-${i}-low`}
            aria-label={`Budget item ${i + 1} low (£)`}
            defaultValue={row.low}
            inputMode="decimal"
            maxLength={16}
            className={INPUT}
          />
          <input
            name={`budget-${i}-high`}
            aria-label={`Budget item ${i + 1} high (£)`}
            defaultValue={row.high}
            inputMode="decimal"
            maxLength={16}
            className={INPUT}
          />
        </div>
      ))}
    </div>
  );
}

function ComparableRows({
  purpose,
  rows,
}: {
  purpose: "VALUATION" | "FORECAST";
  rows: ReportDefaults["comparables"]["VALUATION"];
}) {
  const padded = [
    ...rows,
    ...Array.from({ length: Math.max(0, COMPARABLE_ROWS - rows.length) }, () => ({
      description: "",
      price: "",
      soldOn: "",
      source: "",
    })),
  ];
  const what = purpose === "VALUATION" ? "Valuation comparable" : "Forecast comparable";
  return (
    <div className="space-y-2">
      <div className="hidden grid-cols-[1fr_8rem_9.5rem_9rem] gap-3 text-xs font-semibold text-muted sm:grid">
        <span>Comparable property</span>
        <span>Sold for (£)</span>
        <span>Sold on</span>
        <span>Source</span>
      </div>
      {padded.map((row, i) => (
        <div key={i} className="grid gap-3 sm:grid-cols-[1fr_8rem_9.5rem_9rem]">
          <input
            name={`cmp-${purpose}-${i}-description`}
            aria-label={`${what} ${i + 1}`}
            defaultValue={row.description}
            maxLength={200}
            placeholder={i === 0 ? "e.g. 3-bed terrace, same street, refurbished" : ""}
            className={INPUT}
          />
          <input
            name={`cmp-${purpose}-${i}-price`}
            aria-label={`${what} ${i + 1} price (£)`}
            defaultValue={row.price}
            inputMode="decimal"
            maxLength={16}
            className={INPUT}
          />
          <input
            type="date"
            name={`cmp-${purpose}-${i}-soldOn`}
            aria-label={`${what} ${i + 1} sale date`}
            defaultValue={row.soldOn}
            className={INPUT}
          />
          <input
            name={`cmp-${purpose}-${i}-source`}
            aria-label={`${what} ${i + 1} source`}
            defaultValue={row.source}
            maxLength={120}
            placeholder={i === 0 ? "e.g. Land Registry" : ""}
            className={INPUT}
          />
        </div>
      ))}
    </div>
  );
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-7">
      <div>
        <h2 className="font-semibold text-primary">{title}</h2>
        {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/**
 * The Agent's report form (ADR-085). Save keeps a private working copy;
 * Submit sends a version to the Landlord (and, once mandated, investors).
 */
export function ReportEditor({
  listingId,
  land,
  defaults,
  submittedVersion,
  askingPrice,
}: {
  listingId: string;
  land: boolean;
  defaults: ReportDefaults;
  submittedVersion: number;
  /** The landlord's asking price, shown to the mandated Agent only. */
  askingPrice: string | null;
}) {
  const [state, action, pending] = useActionState(saveReportAction, IDLE);
  const yesNo: [string, string][] = [
    ["yes", "Yes"],
    ["no", "No"],
  ];
  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="listingId" value={listingId} />

      <Section title="Key facts" hint="What you measured and checked on the visit.">
        <div className="grid gap-4 sm:grid-cols-3">
          {!land && (
            <>
              <Field
                name="bedrooms"
                label="Bedrooms"
                defaultValue={defaults.bedrooms}
                inputMode="numeric"
                max={2}
              />
              <Field
                name="bathrooms"
                label="Bathrooms"
                defaultValue={defaults.bathrooms}
                inputMode="numeric"
                max={2}
              />
              <Field
                name="receptions"
                label="Reception rooms"
                defaultValue={defaults.receptions}
                inputMode="numeric"
                max={2}
              />
              <Field
                name="floorAreaSqm"
                label="Floor area (m²)"
                defaultValue={defaults.floorAreaSqm}
                inputMode="numeric"
                max={7}
              />
            </>
          )}
          <Field
            name="plotAreaSqm"
            label={land ? "Plot area (m²)" : "Plot (m², optional)"}
            defaultValue={defaults.plotAreaSqm}
            inputMode="numeric"
            max={9}
          />
          <Select
            name="tenure"
            label="Tenure"
            defaultValue={defaults.tenure}
            options={[
              ["FREEHOLD", "Freehold"],
              ["LEASEHOLD", "Leasehold"],
              ["SHARE_OF_FREEHOLD", "Share of freehold"],
              ["UNKNOWN", "Not known"],
            ]}
          />
          <Field
            name="leaseYears"
            label="Lease years left"
            defaultValue={defaults.leaseYears}
            inputMode="numeric"
            max={3}
            hint="Leasehold only"
          />
          {!land && (
            <>
              <Select
                name="epcRating"
                label="EPC rating"
                defaultValue={defaults.epcRating}
                options={["A", "B", "C", "D", "E", "F", "G"].map((r) => [r, r])}
              />
              <Select
                name="councilTaxBand"
                label="Council tax band"
                defaultValue={defaults.councilTaxBand}
                options={["A", "B", "C", "D", "E", "F", "G", "H", "I"].map((b) => [b, b])}
              />
              <Field
                name="yearBuilt"
                label="Built (approx. year)"
                defaultValue={defaults.yearBuilt}
                inputMode="numeric"
                max={4}
              />
              <Select
                name="parking"
                label="Parking"
                defaultValue={defaults.parking}
                options={yesNo}
              />
              <Select
                name="garden"
                label="Garden"
                defaultValue={defaults.garden}
                options={yesNo}
              />
            </>
          )}
        </div>
      </Section>

      <Section
        title="Condition"
        hint={
          land
            ? "Rate the site; other parts are optional."
            : "Rate every part, with a short note where it helps."
        }
      >
        <ul className="divide-y divide-line">
          {AREAS.map(([area, label]) => (
            <li
              key={area}
              className="grid gap-3 py-3 sm:grid-cols-[12rem_10rem_1fr] sm:items-center"
            >
              <label
                htmlFor={`rating-${area}`}
                className="text-sm font-semibold text-primary"
              >
                {label}
              </label>
              <select
                id={`rating-${area}`}
                name={`rating-${area}`}
                defaultValue={defaults.conditions[area]?.rating ?? ""}
                className={INPUT}
              >
                <option value="">Not rated</option>
                <option value="GOOD">Good</option>
                <option value="FAIR">Fair</option>
                <option value="POOR">Poor</option>
                <option value="URGENT">Urgent</option>
              </select>
              <input
                name={`note-${area}`}
                aria-label={`${label} note`}
                defaultValue={defaults.conditions[area]?.note ?? ""}
                maxLength={300}
                placeholder="Note (optional)"
                className={INPUT}
              />
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Works estimate"
        hint="In pounds. Investors see this range. If you itemise the budget under Future vision, the range becomes its totals."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            name="worksLow"
            label="Low (£)"
            defaultValue={defaults.worksLow}
            inputMode="decimal"
            max={16}
          />
          <Field
            name="worksHigh"
            label="High (£)"
            defaultValue={defaults.worksHigh}
            inputMode="decimal"
            max={16}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="worksNotes" className={LABEL}>
            Breakdown (optional)
          </label>
          <textarea
            id="worksNotes"
            name="worksNotes"
            rows={3}
            maxLength={2000}
            defaultValue={defaults.worksNotes}
            placeholder="e.g. Roof £8,000; rewire £6,500; damp £4,000"
            className={INPUT}
          />
        </div>
      </Section>

      <Section
        title="Your valuation"
        hint="Private: only the landlord and PropLink see it. Never shown to investors."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            name="valueNow"
            label="Value now (£)"
            defaultValue={defaults.valueNow}
            inputMode="decimal"
            max={16}
          />
          <Field
            name="valueAfterWorks"
            label="Value after works (£)"
            defaultValue={defaults.valueAfterWorks}
            inputMode="decimal"
            max={16}
          />
        </div>
        <div className="space-y-2">
          <p className={LABEL}>Comparable sales behind your valuation</p>
          <p className="text-xs text-muted">
            Recent sales of similar properties nearby. Private, like the valuation. The
            landlord needs at least one before they can agree a price.
          </p>
          <ComparableRows purpose="VALUATION" rows={defaults.comparables.VALUATION} />
        </div>
        <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
          <Field
            name="proposedPrice"
            label="Price to agree with the landlord (£)"
            defaultValue={defaults.proposedPrice}
            inputMode="decimal"
            max={16}
            hint="Once you hold the mandate, the landlord must agree this price before you publish. It becomes the fixed purchase price investors see."
          />
          {askingPrice && (
            <div className="space-y-1">
              <p className={LABEL}>Landlord&apos;s asking price</p>
              <p className="py-2.5 text-sm font-semibold text-primary">{askingPrice}</p>
              <p className="text-xs text-muted">
                PropLink alerts its team and offers the landlord an independent RICS
                valuation when your valuation is far from this.
              </p>
            </div>
          )}
        </div>
      </Section>

      <Section
        title="Future vision"
        hint="What investors see before they commit: the plan, its budget, when it should finish and what it could sell for. Needed before you publish."
      >
        <div className="space-y-2">
          <p className={LABEL}>Itemised budget</p>
          <BudgetRows rows={defaults.budget} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="targetFinishOn" className={LABEL}>
              Target finish
            </label>
            <input
              id="targetFinishOn"
              name="targetFinishOn"
              type="date"
              defaultValue={defaults.targetFinishOn}
              className={INPUT}
            />
          </div>
          <Field
            name="forecastSale"
            label="Forecast sale value after works (£)"
            defaultValue={defaults.forecastSale}
            inputMode="decimal"
            max={16}
          />
        </div>
        <div className="space-y-2">
          <p className={LABEL}>Comparable sales behind the forecast</p>
          <ComparableRows purpose="FORECAST" rows={defaults.comparables.FORECAST} />
        </div>
        <p className="rounded-2xl border border-line bg-surface p-3 text-xs text-muted">
          Investors see this with the label &ldquo;Forecasts are estimates, not
          promises.&rdquo; Each version you send is kept and dated; the published one
          never changes.
        </p>
      </Section>

      <Section
        title="Title and description"
        hint="In your own words. Don't include the street or full postcode: investors see the address only if the landlord allows it."
      >
        <div className="space-y-1">
          <label htmlFor="title" className={LABEL}>
            Title
          </label>
          <input
            id="title"
            name="title"
            maxLength={120}
            defaultValue={defaults.title}
            placeholder="e.g. Three-bed terrace needing full refurbishment"
            className={INPUT}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="description" className={LABEL}>
            Description
          </label>
          <textarea
            id="description"
            name="description"
            rows={8}
            maxLength={5000}
            defaultValue={defaults.description}
            className={INPUT}
          />
        </div>
        <button
          type="submit"
          name="intent"
          value="describe"
          disabled={pending}
          className={SECONDARY}
        >
          Write the description for me
        </button>
        <p className="text-xs text-muted">
          Saves your answers, then drafts a description from your facts and condition
          ratings (replacing the text above). Always check it.
        </p>
      </Section>

      <div className="sticky bottom-4 flex flex-wrap items-center gap-4 rounded-3xl border border-line bg-white/95 p-4 shadow-sm backdrop-blur">
        <button
          type="submit"
          name="intent"
          value="save"
          disabled={pending}
          className={SECONDARY}
        >
          {pending ? "Saving…" : "Save draft"}
        </button>
        <button
          type="submit"
          name="intent"
          value="submit"
          disabled={pending}
          className={BUTTON}
        >
          {submittedVersion > 0 ? "Send updated report" : "Submit report"}
        </button>
        {state.kind !== "idle" && (
          <p
            role={state.kind === "error" ? "alert" : "status"}
            className={
              state.kind === "error" ? "text-sm text-danger" : "text-sm text-success"
            }
          >
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

/** Upload through the secure pipeline, then attach to the report. */
export function ReportFileUploader({ listingId }: { listingId: string }) {
  const router = useRouter();
  const [kind, setKind] = useState("PHOTO");
  const [label, setLabel] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload(files: FileList) {
    setBusy(true);
    try {
      for (const file of Array.from(files)) {
        setStatus(`Uploading and scanning ${file.name}…`);
        const response = await fetch("/api/uploads/files", {
          method: "POST",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-File-Name": encodeURIComponent(file.name),
            "X-Upload-Purpose": "document",
            "X-Proplink-Request": "1",
          },
          body: file,
        });
        const body = (await response.json().catch(() => ({}))) as {
          fileId?: string;
          error?: string;
        };
        if (!response.ok || !body.fileId) {
          setStatus(body.error ?? `Upload of ${file.name} failed.`);
          return;
        }
        const attached = await attachReportFileAction(
          listingId,
          body.fileId,
          kind,
          label,
        );
        if (!attached.ok) {
          setStatus(attached.error ?? "Could not add the file.");
          return;
        }
      }
      setStatus("Added. Location data is removed from photos automatically.");
      setLabel("");
      router.refresh();
    } catch {
      setStatus("Upload failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-2xl border border-dashed border-accent/30 bg-pale/40 p-5">
      <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
        <div className="space-y-1">
          <label htmlFor="report-file-kind" className={LABEL}>
            What is it?
          </label>
          <select
            id="report-file-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className={INPUT}
          >
            <option value="PHOTO">Photo</option>
            <option value="FLOOR_PLAN">Floor plan</option>
            <option value="EPC_CERTIFICATE">EPC certificate</option>
            <option value="DOCUMENT">Other document (survey, report)</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="report-file-label" className={LABEL}>
            Label (optional)
          </label>
          <input
            id="report-file-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={60}
            placeholder={kind === "PHOTO" ? "e.g. Kitchen" : "e.g. Damp survey"}
            className={INPUT}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="report-file-input" className={LABEL}>
            Files
          </label>
          <input
            id="report-file-input"
            type="file"
            multiple={kind === "PHOTO"}
            disabled={busy}
            accept={kind === "PHOTO" ? "image/jpeg,image/png,image/webp" : undefined}
            onChange={(e) => {
              if (e.target.files?.length) void upload(e.target.files);
              e.target.value = "";
            }}
            className="block w-full text-sm text-muted file:mr-3 file:rounded-full file:border-0 file:bg-accent file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white"
          />
        </div>
      </div>
      <p className="text-xs text-muted">
        Up to 40 photos and 10 plans or documents. Every file is scanned for malware and
        kept private; photos lose their location data. Avoid photos that show the house
        number.
      </p>
      {status && (
        <p role="status" aria-live="polite" className="text-sm text-muted">
          {status}
        </p>
      )}
    </div>
  );
}
