import { Panel } from "@/components/portal/Detail";
import { ActionButton } from "@/components/projects/ActionButton";
import { day } from "@/components/projects/format";
import {
  cancelLegalPaymentAction,
  confirmLegalPaymentAction,
  issueInvoiceAction,
  payInvoiceAction,
  recordLegalPaymentAction,
  refundInvoiceAction,
  startPayoutSetupAction,
  voidInvoiceAction,
} from "@/components/projects/solicitorFeeActions";
import { Badge } from "@/components/ui/badge";
import { formatPence } from "@/services/projects/common";
import {
  INVOICE_KIND_LABEL,
  LEGAL_PAYMENT_LABEL,
  type solicitorFeesView,
} from "@/services/solicitorFees/fees";

/**
 * Solicitor fees (ADR-087). Invoiced fees are paid by the Lead Investor by
 * card, straight to the firm; client money (deposit, completion) is only
 * tracked here and paid by bank transfer to the firm's client account.
 */

type View = NonNullable<Awaited<ReturnType<typeof solicitorFeesView>>>;

const INPUT = "w-full rounded-lg border border-line bg-white px-2 py-1.5 text-sm";

const INVOICE_STATUS: Record<
  string,
  { label: string; tone: "warning" | "success" | "default" | "danger" }
> = {
  ISSUED: { label: "To pay", tone: "warning" },
  PAID: { label: "Paid", tone: "success" },
  VOID: { label: "Cancelled", tone: "default" },
  REFUNDED: { label: "Refunded", tone: "danger" },
};

const PAYMENT_STATUS: Record<
  string,
  { label: string; tone: "warning" | "success" | "default" }
> = {
  DUE: { label: "Due", tone: "warning" },
  PAID_OUTSIDE: { label: "Paid to client account", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "default" },
};

/** The standard conveyancing fraud warning, shown wherever money is sent. */
export const BANK_DETAILS_WARNING =
  "Before you send money by bank transfer, call the firm on the phone number listed on the SRA register and confirm its client account details. Never trust bank details sent by email or message. PropLink never sends bank details.";

export function SolicitorFeesPanel({
  view,
  projectId,
  path,
}: {
  view: View;
  projectId: string;
  path: string;
}) {
  const { role } = view;
  const toPay = view.invoices.filter((invoice) => invoice.status === "ISSUED");
  const due = view.payments.filter((payment) => payment.status === "DUE");
  const settings = {
    engagement: formatPence(view.settings.maxEngagementFeeGBP),
    card: formatPence(view.settings.maxCardPaymentGBP),
  };

  const description =
    role === "LEAD"
      ? "You pay the solicitor's fees for the investors. Invoiced fees can be paid here by card and go straight to the law firm; PropLink takes nothing. The deposit and completion money go to the firm's client account by bank transfer, never through PropLink."
      : role === "SOLICITOR"
        ? "Invoice your fees here and the Lead Investor can pay them by card, straight into your firm's account. Record the deposit and completion money that must reach your client account; PropLink never handles client money."
        : "Invoices the Lead Investor pays by card (straight to the firm) and client money tracked as paid outside PropLink.";

  return (
    <Panel
      title="Solicitor fees and payments"
      tone={
        role === "LEAD" && (toPay.length > 0 || due.length > 0) ? "attention" : "default"
      }
      description={description}
    >
      <div className="space-y-6 text-sm" data-testid="solicitor-fees">
        {!view.cardPayments && role !== "ADMIN" && (
          <p className="rounded-lg bg-surface px-3 py-2 text-muted">
            Card payments of solicitor invoices are not switched on yet. Pay the firm
            directly as it asks.
          </p>
        )}

        {role === "SOLICITOR" && view.cardPayments && view.firm && (
          <section className="space-y-2">
            <h3 className="font-semibold text-primary">
              Card payments for {view.firm.name}
            </h3>
            {view.firm.payoutsEnabled ? (
              <p className="text-success" data-testid="payouts-ready">
                Ready: card payments go straight to your firm&apos;s account.
              </p>
            ) : view.canSetUpPayouts ? (
              <ActionButton
                action={startPayoutSetupAction}
                hidden={{ projectId, path }}
                label="Set up card payments"
                pendingLabel="Opening set-up…"
              >
                <p className="text-muted">
                  Stripe checks your firm and its bank account once. Payments then go to
                  your firm (your office account), never to PropLink.
                </p>
              </ActionButton>
            ) : null}
          </section>
        )}

        <section className="space-y-2">
          <h3 className="font-semibold text-primary">Invoices paid by card</h3>
          {view.invoices.length === 0 ? (
            <p className="text-muted">No invoices yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {view.invoices.map((invoice) => {
                const status = INVOICE_STATUS[invoice.status]!;
                return (
                  <li
                    key={invoice.id}
                    className="space-y-2 p-3"
                    data-testid="solicitor-invoice"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p>
                        <span className="font-semibold text-primary">
                          {INVOICE_KIND_LABEL[invoice.kind]}
                        </span>{" "}
                        · invoice {invoice.reference} · {invoice.firm.name}
                      </p>
                      <p className="flex items-center gap-2">
                        <span className="font-semibold text-primary">
                          {formatPence(invoice.amountGBP)}
                        </span>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </p>
                    </div>
                    <p className="text-muted">
                      {invoice.description} · issued {day(invoice.issuedAt)}
                      {invoice.paidAt ? ` · paid ${day(invoice.paidAt)}` : ""}
                      {invoice.voidReason ? ` · cancelled: ${invoice.voidReason}` : ""}
                      {invoice.refundReason ? ` · refunded: ${invoice.refundReason}` : ""}
                    </p>

                    {invoice.status === "ISSUED" && role === "LEAD" && view.canPay && (
                      <ActionButton
                        action={payInvoiceAction}
                        hidden={{ invoiceId: invoice.id, path }}
                        label={`Pay ${formatPence(invoice.amountGBP)} by card`}
                        pendingLabel="Opening secure checkout…"
                      />
                    )}
                    {invoice.status === "ISSUED" && role === "LEAD" && !view.canPay && (
                      <p className="text-muted">
                        Card payment is not available for this firm right now; pay the
                        firm as its invoice says.
                      </p>
                    )}
                    {invoice.status === "ISSUED" &&
                      (role === "SOLICITOR" || view.canRefund) && (
                        <ActionButton
                          action={voidInvoiceAction}
                          hidden={{ invoiceId: invoice.id, path }}
                          label="Cancel invoice"
                          tone="danger"
                        >
                          <input
                            name="reason"
                            required
                            minLength={3}
                            maxLength={500}
                            aria-label="Why it is cancelled"
                            placeholder="Reason, e.g. issued in error"
                            className={INPUT}
                          />
                        </ActionButton>
                      )}
                    {invoice.status === "PAID" && view.canRefund && (
                      <ActionButton
                        action={refundInvoiceAction}
                        hidden={{ invoiceId: invoice.id, path }}
                        label="Refund in full"
                        tone="danger"
                      >
                        <input
                          name="reason"
                          required
                          minLength={3}
                          maxLength={500}
                          aria-label="Why it is refunded"
                          placeholder="Reason (shown to the Lead Investor and solicitor)"
                          className={INPUT}
                        />
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {role === "SOLICITOR" && view.canIssue && (
            <div className="rounded-xl border border-line p-3">
              <h4 className="mb-2 font-semibold text-primary">Send an invoice</h4>
              <ActionButton
                action={issueInvoiceAction}
                hidden={{ projectId, path }}
                label="Send invoice"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 font-medium text-primary">
                    For
                    <select name="kind" required defaultValue="" className={INPUT}>
                      <option value="" disabled>
                        Choose
                      </option>
                      <option value="ENGAGEMENT">
                        Engagement fee (up to {settings.engagement})
                      </option>
                      <option value="DISBURSEMENT">Searches and disbursements</option>
                      <option value="ABORTIVE">Abortive fees</option>
                    </select>
                  </label>
                  <label className="space-y-1 font-medium text-primary">
                    Your invoice number
                    <input name="reference" required maxLength={60} className={INPUT} />
                  </label>
                  <label className="space-y-1 font-medium text-primary sm:col-span-2">
                    What it covers
                    <input
                      name="description"
                      required
                      minLength={3}
                      maxLength={300}
                      placeholder="e.g. Local authority, drainage and environmental searches"
                      className={INPUT}
                    />
                  </label>
                  <label className="space-y-1 font-medium text-primary">
                    Amount (£, up to {settings.card})
                    <input
                      name="amount"
                      required
                      inputMode="decimal"
                      placeholder="350.00"
                      className={INPUT}
                    />
                  </label>
                </div>
                <p className="text-xs text-muted">
                  Only invoice fees and disbursements your firm has billed (office money).
                  Never ask for client money here.
                </p>
              </ActionButton>
            </div>
          )}
          {role === "SOLICITOR" &&
            view.cardPayments &&
            !view.canIssue &&
            view.firm?.payoutsEnabled && (
              <p className="text-muted">
                Invoices can be sent while the project is live and your firm is approved.
              </p>
            )}
        </section>

        <section className="space-y-2">
          <h3 className="font-semibold text-primary">
            Deposit and completion money (bank transfer to the client account)
          </h3>
          {(role === "LEAD" || role === "SOLICITOR") && (
            <p
              className="rounded-lg bg-warning/10 px-3 py-2 font-medium text-warning"
              role="note"
              data-testid="bank-details-warning"
            >
              {BANK_DETAILS_WARNING}
            </p>
          )}
          {view.payments.length === 0 ? (
            <p className="text-muted">Nothing recorded yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {view.payments.map((payment) => {
                const status = PAYMENT_STATUS[payment.status]!;
                return (
                  <li
                    key={payment.id}
                    className="space-y-2 p-3"
                    data-testid="legal-payment"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-primary">
                        {LEGAL_PAYMENT_LABEL[payment.kind]}
                      </p>
                      <p className="flex items-center gap-2">
                        <span className="font-semibold text-primary">
                          {formatPence(payment.amountGBP)}
                        </span>
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </p>
                    </div>
                    <p className="text-muted">
                      Due {day(payment.dueOn)}
                      {payment.note ? ` · ${payment.note}` : ""}
                      {payment.confirmedAt
                        ? ` · Lead Investor confirmed ${day(payment.confirmedAt)}`
                        : ""}
                      {payment.cancelReason
                        ? ` · cancelled: ${payment.cancelReason}`
                        : ""}
                    </p>
                    {payment.status === "DUE" && role === "LEAD" && (
                      <ActionButton
                        action={confirmLegalPaymentAction}
                        hidden={{ paymentId: payment.id, path }}
                        label="I have paid this to the firm's client account"
                        tone="secondary"
                      />
                    )}
                    {payment.status === "DUE" &&
                      (role === "SOLICITOR" || view.canRefund) && (
                        <ActionButton
                          action={cancelLegalPaymentAction}
                          hidden={{ paymentId: payment.id, path }}
                          label="Cancel"
                          tone="danger"
                        >
                          <input
                            name="reason"
                            required
                            minLength={3}
                            maxLength={500}
                            aria-label="Why it is cancelled"
                            placeholder="Reason, e.g. amount changed"
                            className={INPUT}
                          />
                        </ActionButton>
                      )}
                  </li>
                );
              })}
            </ul>
          )}

          {role === "SOLICITOR" && view.canRecordPayments && (
            <div className="rounded-xl border border-line p-3">
              <h4 className="mb-2 font-semibold text-primary">Record an amount due</h4>
              <ActionButton
                action={recordLegalPaymentAction}
                hidden={{ projectId, path }}
                label="Record"
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="space-y-1 font-medium text-primary">
                    What
                    <select name="kind" required defaultValue="" className={INPUT}>
                      <option value="" disabled>
                        Choose
                      </option>
                      <option value="DEPOSIT">Exchange deposit</option>
                      <option value="COMPLETION">
                        Completion money (completion statement total)
                      </option>
                    </select>
                  </label>
                  <label className="space-y-1 font-medium text-primary">
                    Amount (£)
                    <input name="amount" required inputMode="decimal" className={INPUT} />
                  </label>
                  <label className="space-y-1 font-medium text-primary">
                    Due by
                    <input name="dueOn" type="date" required className={INPUT} />
                  </label>
                  <label className="space-y-1 font-medium text-primary sm:col-span-3">
                    Note (optional, no bank details)
                    <input name="note" maxLength={500} className={INPUT} />
                  </label>
                </div>
              </ActionButton>
            </div>
          )}
        </section>

        {role === "ADMIN" && (
          <p className="text-xs text-muted">
            Card limits: engagement fee {settings.engagement}, any invoice {settings.card}{" "}
            (change them on the Solicitor panel page).
          </p>
        )}
      </div>
    </Panel>
  );
}
