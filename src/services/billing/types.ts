import type {
  BillingInterval,
  SubscriptionAudience,
  SubscriptionStatus,
} from "@/generated/prisma/enums";

/**
 * Billing provider contract (Phase 3 Task 1, ADR-042). Subscriptions only:
 * hosted Checkout to subscribe, hosted portal to manage, verified webhooks to
 * learn what happened. Card data never reaches the app.
 */

/** Provider events, normalised so the webhook logic is provider-neutral. */
export type BillingEventData =
  | {
      kind: "checkout_completed";
      profileId: string | null;
      customerId: string | null;
      subscriptionId: string | null;
    }
  | {
      kind: "subscription";
      subscriptionId: string;
      customerId: string;
      profileId: string | null;
      audience: SubscriptionAudience | null;
      status: SubscriptionStatus;
      priceId: string;
      /** Set by the mock for demo plans, which have no stored price row. */
      interval?: BillingInterval;
      currentPeriodEnd: Date | null;
      cancelAtPeriodEnd: boolean;
    }
  | { kind: "invoice_failed"; subscriptionId: string | null; customerId: string | null }
  | { kind: "invoice_paid"; subscriptionId: string | null }
  /** ADR-087: a solicitor fee Checkout finished (paid is false until the money is in). */
  | {
      kind: "fee_checkout_completed";
      sessionId: string;
      invoiceId: string | null;
      paymentRef: string | null;
      amountPence: number;
      paid: boolean;
    }
  /** ADR-087: a solicitor fee Checkout expired unpaid. */
  | { kind: "fee_checkout_expired"; sessionId: string; invoiceId: string | null }
  | { kind: "ignored" };

/** Metadata value that marks a Checkout as a solicitor fee (ADR-087). */
export const SOLICITOR_FEE_PURPOSE = "solicitor_fee";

export type BillingEvent = {
  id: string;
  type: string;
  created: Date;
  data: BillingEventData;
};

export interface BillingProvider {
  readonly name: "mock" | "stripe";
  /** Creates an immutable recurring GBP price. */
  createPrice(input: {
    audience: SubscriptionAudience;
    interval: BillingInterval;
    amountPence: number;
  }): Promise<{ priceId: string }>;
  createCheckoutSession(input: {
    profileId: string;
    audience: SubscriptionAudience;
    email: string;
    customerId: string | null;
    /** A stored provider price, or a demo price (non-production only, OD-01). */
    price:
      | { kind: "stored"; priceId: string }
      | { kind: "demo"; amountPence: number; interval: BillingInterval };
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ url: string }>;
  /**
   * The same subscription Checkout, mounted inside the app's subscription
   * popup instead of a redirect (Stripe Embedded Checkout). Returns the
   * session's client secret; the mock returns a signed token that the popup's
   * test checkout submits. Card data still never reaches the app.
   */
  createEmbeddedCheckoutSession(input: {
    profileId: string;
    audience: SubscriptionAudience;
    email: string;
    customerId: string | null;
    price:
      | { kind: "stored"; priceId: string }
      | { kind: "demo"; amountPence: number; interval: BillingInterval };
    returnUrl: string;
  }): Promise<{ clientSecret: string }>;
  createPortalSession(input: {
    customerId: string;
    returnUrl: string;
  }): Promise<{ url: string }>;
  /** Verifies the signature over the exact raw body; throws BillingSignatureError. */
  parseWebhook(rawBody: string, headers: Headers): BillingEvent;

  // ── ADR-087: solicitor fees, paid straight to the firm (Stripe Connect) ──

  /** Creates the firm's own connected account. */
  createPayoutAccount(input: {
    firmId: string;
    firmName: string;
    email: string;
  }): Promise<{ accountId: string }>;
  /** A one-time link to the provider's hosted set-up for that account. */
  createPayoutOnboardingLink(input: {
    accountId: string;
    refreshUrl: string;
    returnUrl: string;
  }): Promise<{ url: string }>;
  /** Whether the account can take card payments and receive payouts. */
  getPayoutAccountStatus(accountId: string): Promise<{ payoutsEnabled: boolean }>;
  /**
   * A one-off hosted Checkout for one solicitor invoice. The charge is made
   * on behalf of the firm and the whole amount is transferred to its
   * account: PropLink takes no fee (OD-41).
   */
  createFeeCheckoutSession(input: {
    invoiceId: string;
    projectId: string;
    payerProfileId: string;
    payerEmail: string;
    amountPence: number;
    description: string;
    destinationAccountId: string;
    successUrl: string;
    cancelUrl: string;
    expiresAt: Date;
  }): Promise<{ sessionId: string; url: string }>;
  /** Refunds the whole payment and takes the money back from the firm. */
  refundFeePayment(input: {
    paymentRef: string;
    invoiceId: string;
  }): Promise<{ refundRef: string }>;
}

export class BillingSignatureError extends Error {
  constructor() {
    super("Invalid billing webhook signature");
    this.name = "BillingSignatureError";
  }
}

export class BillingUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`Billing provider unavailable: ${reason}`);
    this.name = "BillingUnavailableError";
  }
}

/** Provider status strings ("past_due") → our enum ("PAST_DUE"). */
export function toSubscriptionStatus(status: string): SubscriptionStatus {
  const known: Record<string, SubscriptionStatus> = {
    incomplete: "INCOMPLETE",
    incomplete_expired: "INCOMPLETE_EXPIRED",
    trialing: "TRIALING",
    active: "ACTIVE",
    past_due: "PAST_DUE",
    canceled: "CANCELED",
    unpaid: "UNPAID",
    paused: "PAUSED",
  };
  return known[status] ?? "INCOMPLETE";
}

export const AUDIENCES = [
  "AGENT",
  "LEAD_INVESTOR",
  "CO_INVESTOR",
  "SOLICITOR",
] as const satisfies readonly SubscriptionAudience[];

export function toAudience(value: unknown): SubscriptionAudience | null {
  return typeof value === "string" && (AUDIENCES as readonly string[]).includes(value)
    ? (value as SubscriptionAudience)
    : null;
}
