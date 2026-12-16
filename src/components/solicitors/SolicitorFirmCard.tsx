import type { SolicitorPublicCard } from "@/services/solicitorMembership/membership";

const SECTION_HEADING = "text-sm font-semibold tracking-wide text-muted uppercase";

const pounds = (pence: bigint) =>
  new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: pence % BigInt(100) === BigInt(0) ? 0 : 2,
  }).format(Number(pence) / 100);

const monthYear = (d: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "Europe/London",
  }).format(d);

/**
 * An approved Solicitor's firm and published fixed fees on their profile
 * (Brief v3.0 §2, ADR-095). Each project still confirms its exact fee in
 * the agreement (fee layer 2).
 */
export function SolicitorFirmCard({ card }: { card: SolicitorPublicCard }) {
  const fees = card.fees?.items.filter((i) => i.kind === "FEE") ?? [];
  const disbursements = card.fees?.items.filter((i) => i.kind === "DISBURSEMENT") ?? [];
  return (
    <>
      <section aria-labelledby="firm" data-testid="solicitor-firm">
        <h2 id="firm" className={SECTION_HEADING}>
          Firm
        </h2>
        <dl className="mt-3 grid gap-4 rounded-2xl border border-line bg-white p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted">Firm</dt>
            <dd className="font-semibold text-primary">{card.firmName}</dd>
          </div>
          {card.sraFirmNumber && (
            <div>
              <dt className="text-xs text-muted">SRA firm number</dt>
              <dd className="text-body">{card.sraFirmNumber}</dd>
            </div>
          )}
          {card.experienceYears !== null && (
            <div>
              <dt className="text-xs text-muted">Property experience</dt>
              <dd className="text-body">
                {card.experienceYears} year{card.experienceYears === 1 ? "" : "s"}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-muted">Indemnity insurance</dt>
            <dd className="text-body">
              {card.insuranceInDate ? "Checked by PropLink, in date" : "Renewal due"}
            </dd>
          </div>
          {card.regions.length > 0 && (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Regions covered</dt>
              <dd className="text-body">{card.regions.join(", ")}</dd>
            </div>
          )}
          {card.workTypes.length > 0 && (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted">Work</dt>
              <dd className="text-body">{card.workTypes.join(", ")}</dd>
            </div>
          )}
        </dl>
      </section>

      {card.fees && (
        <section aria-labelledby="fees" data-testid="solicitor-fees">
          <h2 id="fees" className={SECTION_HEADING}>
            Fixed fees
          </h2>
          <div className="mt-3 rounded-2xl border border-line bg-white p-4 text-sm">
            <table className="w-full">
              <caption className="sr-only">Fixed fees and usual disbursements</caption>
              <tbody className="divide-y divide-line">
                {[...fees, ...disbursements].map((item, i) => (
                  <tr key={i}>
                    <th scope="row" className="py-2 text-left font-normal text-body">
                      {item.label}
                      {item.kind === "DISBURSEMENT" && (
                        <span className="ml-2 text-xs text-muted">disbursement</span>
                      )}
                    </th>
                    <td className="py-2 text-right font-semibold text-primary">
                      {pounds(item.amountGBP)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-xs text-muted">
              Version {card.fees.version}
              {card.fees.approvedAt &&
                `, checked by PropLink ${monthYear(card.fees.approvedAt)}`}
              . Each project confirms its exact fee in the agreement.
            </p>
          </div>
        </section>
      )}
    </>
  );
}
