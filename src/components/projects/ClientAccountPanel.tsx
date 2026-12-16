import { ActionButton } from "@/components/projects/ActionButton";
import {
  clientPaymentAction,
  sourceOfFundsAction,
  voidClientPaymentAction,
} from "@/components/projects/clientAccountActions";
import { day } from "@/components/projects/format";
import type { ClientAccountView } from "@/services/projects/clientAccount";
import { formatPounds } from "@/services/projects/shares";

const input = "rounded-lg border border-line bg-white px-2 py-1 text-sm text-body";

const FUNDS: Record<string, string> = {
  AWAITING: "Awaiting funds",
  RECEIVED: "Received",
  PART_RECEIVED: "Part received",
  RETURNED: "Returned",
};

const CHECK: Record<string, string> = {
  IN_PROGRESS: "Check in progress",
  PASSED: "Check passed",
  FAILED: "Check failed",
};

const KIND: Record<string, string> = {
  CAPITAL_RETURN: "Capital returned",
  PROFIT_SHARE: "Profit share",
  LANDLORD_PRICE: "Landlord's agreed price",
  AGENT_FEE: "Agent's sales fee",
  WORKS_COSTS: "Works and costs",
  SOLICITOR_FEE: "Solicitor's fee",
  PLATFORM_FEE: "PropLink platform fee",
  OTHER: "Other",
};

function H({ children }: { children: React.ReactNode }) {
  return <h3 className="mt-6 mb-2 text-sm font-semibold text-primary">{children}</h3>;
}

/**
 * The Solicitor's client-account view (Brief v3.0 §6; ADR-102): funds in per
 * pledge with the source-of-funds check, payments out, and what is held.
 * Tracking only: the money itself moves through the firm's client account.
 */
export function ClientAccountPanel({
  view,
  projectId,
  path,
  payees,
  readOnly = false,
}: {
  view: ClientAccountView;
  projectId: string;
  path: string;
  payees: { id: string; label: string }[];
  readOnly?: boolean;
}) {
  return (
    <div data-testid="client-account">
      <dl className="grid gap-3 sm:grid-cols-3">
        {[
          ["Received", view.totals.inGBP, "client-account-in"],
          ["Paid out", view.totals.outGBP, "client-account-out"],
          ["Held", view.totals.heldGBP, "client-account-held"],
        ].map(([label, amount, testId]) => (
          <div
            key={String(label)}
            className="rounded-lg border border-line bg-white p-3"
            data-testid={String(testId)}
          >
            <dt className="text-xs font-medium text-muted uppercase">{String(label)}</dt>
            <dd className="text-lg font-semibold text-primary">
              {formatPounds(amount as bigint)}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted">
        Recorded by you for tracking. No money moves through PropLink.
      </p>

      <H>Funds in and source-of-funds checks</H>
      {view.pledges.length === 0 ? (
        <p className="text-sm text-muted">No pledges yet.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {view.pledges.map((row) => (
            <li
              key={row.pledgeId}
              className="rounded-lg border border-line bg-white p-3"
              data-testid="client-account-pledge"
            >
              <p className="text-body">
                {row.investor} · pledged {formatPounds(row.pledgedGBP)} ·{" "}
                {row.fundStatus ? FUNDS[row.fundStatus] : "Funds not recorded"}
                {row.receivedGBP > BigInt(0) &&
                  ` (${formatPounds(row.receivedGBP)})`} ·{" "}
                <span data-testid="source-of-funds">
                  {row.sourceOfFunds ? CHECK[row.sourceOfFunds.status] : "Not checked"}
                </span>
              </p>
              {row.receivedBeforeCheck && (
                <p className="mt-1 text-xs text-danger" role="alert">
                  Funds are recorded as received before the source-of-funds check passed.
                </p>
              )}
              {!readOnly && (
                <div className="mt-2">
                  <ActionButton
                    action={sourceOfFundsAction}
                    hidden={{ pledgeId: row.pledgeId, path }}
                    label="Record check"
                    tone="secondary"
                  >
                    <div className="flex flex-wrap gap-2">
                      <select name="status" className={input} aria-label="Check result">
                        {Object.entries(CHECK).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <input
                        name="note"
                        placeholder="Note (needed if failed)"
                        className={input}
                      />
                    </div>
                  </ActionButton>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <H>Payments out</H>
      {view.payments.length === 0 ? (
        <p className="text-sm text-muted">No payments recorded.</p>
      ) : (
        <ul className="space-y-2 text-sm" data-testid="client-account-payments">
          {view.payments.map((payment) => (
            <li key={payment.id} className="rounded-lg border border-line bg-white p-3">
              <p className={payment.voidedAt ? "text-muted line-through" : "text-body"}>
                {day(payment.paidOn)} · {KIND[payment.kind]} · {payment.payee} ·{" "}
                <strong>{formatPounds(payment.amountGBP)}</strong>
                {payment.reference && ` · ${payment.reference}`}
              </p>
              {payment.voidedAt ? (
                <p className="text-xs text-muted">Voided: {payment.voidReason}</p>
              ) : (
                !readOnly && (
                  <ActionButton
                    action={voidClientPaymentAction}
                    hidden={{ paymentId: payment.id, path }}
                    label="Void"
                    tone="danger"
                  >
                    <input
                      name="reason"
                      required
                      minLength={3}
                      placeholder="Why it is voided"
                      className={input}
                    />
                  </ActionButton>
                )
              )}
            </li>
          ))}
        </ul>
      )}

      {!readOnly && (
        <div className="mt-4 rounded-lg border border-line bg-white p-3">
          <ActionButton
            action={clientPaymentAction}
            hidden={{ projectId, path }}
            label="Record payment"
          >
            <div className="grid gap-2 sm:grid-cols-2">
              <select name="kind" className={input} aria-label="What the payment was">
                {Object.entries(KIND).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                name="payeeId"
                className={input}
                aria-label="Paid to"
                defaultValue=""
              >
                <option value="">Someone not on the project (name below)</option>
                {payees.map((payee) => (
                  <option key={payee.id} value={payee.id}>
                    {payee.label}
                  </option>
                ))}
              </select>
              <input
                name="payeeName"
                placeholder="Payee name (contractor, PropLink…)"
                className={input}
              />
              <input
                name="amount"
                inputMode="decimal"
                required
                placeholder="Amount (£)"
                className={input}
              />
              <input
                name="paidOn"
                type="date"
                required
                className={input}
                aria-label="Date paid"
              />
              <input
                name="reference"
                placeholder="Reference (optional)"
                className={input}
              />
            </div>
          </ActionButton>
        </div>
      )}
    </div>
  );
}
