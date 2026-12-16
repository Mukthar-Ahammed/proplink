import { day } from "@/components/projects/format";
import { formatPounds } from "@/services/projects/shares";

const CHECK: Record<string, string> = {
  IN_PROGRESS: "The Solicitor's source-of-funds check is in progress.",
  PASSED: "The Solicitor's source-of-funds check has passed.",
  FAILED: "The Solicitor's source-of-funds check did not pass. They will contact you.",
};

const KIND: Record<string, string> = {
  CAPITAL_RETURN: "Capital returned",
  PROFIT_SHARE: "Profit share",
  LANDLORD_PRICE: "Agreed price",
  AGENT_FEE: "Sales fee",
  WORKS_COSTS: "Works and costs",
  SOLICITOR_FEE: "Solicitor's fee",
  PLATFORM_FEE: "Platform fee",
  OTHER: "Payment",
};

/**
 * A party's own part of the Solicitor's client account (ADR-102): their
 * source-of-funds check and the payments the Solicitor recorded to them.
 */
export function MyClientAccount({
  view,
}: {
  view: {
    sourceOfFunds: { status: string; recordedAt: Date } | null;
    payments: {
      id: string;
      kind: string;
      amountGBP: bigint;
      paidOn: Date;
      reference: string | null;
    }[];
  };
}) {
  return (
    <div className="space-y-2 text-sm text-body" data-testid="my-client-account">
      {view.sourceOfFunds && (
        <p data-testid="my-source-of-funds">
          {CHECK[view.sourceOfFunds.status]} ({day(view.sourceOfFunds.recordedAt)})
        </p>
      )}
      {view.payments.length > 0 && (
        <ul className="divide-y divide-line">
          {view.payments.map((payment) => (
            <li key={payment.id} className="py-1">
              {day(payment.paidOn)} · {KIND[payment.kind]} ·{" "}
              <strong>{formatPounds(payment.amountGBP)}</strong>
              {payment.reference && ` · ${payment.reference}`}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted">
        Paid from the Solicitor&apos;s client account. No money moves through PropLink.
      </p>
    </div>
  );
}
