import "server-only";

import Stripe from "stripe";

import type { BillingInterval, SubscriptionAudience } from "@/generated/prisma/enums";
import {
  BillingSignatureError,
  BillingUnavailableError,
  SOLICITOR_FEE_PURPOSE,
  toAudience,
  toSubscriptionStatus,
  type BillingEvent,
  type BillingEventData,
  type BillingProvider,
} from "@/services/billing/types";

const API_VERSION = "2026-10-28.endive";

const AUDIENCE_NAME: Record<SubscriptionAudience, string> = {
  AGENT: "PropLink Agent subscription",
  LEAD_INVESTOR: "PropLink Lead Investor subscription",
  CO_INVESTOR: "PropLink Co-Investor subscription",
  SOLICITOR: "PropLink Solicitor subscription",
};

const id = (value: string | { id: string } | null | undefined): string | null =>
  value == null ? null : typeof value === "string" ? value : value.id;

/**
 * Stripe Checkout + Customer Portal + verified webhooks: subscriptions, and
 * (ADR-087) one-off solicitor fees paid straight to the firm's connected
 * account. Never investment money.
 */
export class StripeBillingProvider implements BillingProvider {
  readonly name = "stripe" as const;
  private readonly stripe: Stripe;

  constructor(
    secretKey: string,
    private readonly webhookSecret: string,
  ) {
    this.stripe = new Stripe(secretKey, {
      apiVersion: API_VERSION,
      maxNetworkRetries: 2,
      timeout: 20_000,
      appInfo: { name: "PropLink UK" },
    });
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const code = error instanceof Stripe.errors.StripeError ? error.type : "unknown";
      console.error(
        JSON.stringify({ event: "billing.provider_error", provider: "stripe", code }),
      );
      throw new BillingUnavailableError(code);
    }
  }

  async createPrice(input: {
    audience: SubscriptionAudience;
    interval: BillingInterval;
    amountPence: number;
  }) {
    const price = await this.call(() =>
      this.stripe.prices.create({
        currency: "gbp",
        unit_amount: input.amountPence,
        recurring: { interval: input.interval === "YEAR" ? "year" : "month" },
        product_data: { name: AUDIENCE_NAME[input.audience] },
        metadata: { audience: input.audience },
      }),
    );
    return { priceId: price.id };
  }

  async createCheckoutSession(input: {
    profileId: string;
    audience: SubscriptionAudience;
    email: string;
    customerId: string | null;
    price:
      | { kind: "stored"; priceId: string }
      | { kind: "demo"; amountPence: number; interval: BillingInterval };
    successUrl: string;
    cancelUrl: string;
  }) {
    // A demo price (non-production, before the Admin sets real ones) is sent
    // inline, so Stripe test-mode Checkout opens without a stored price.
    const lineItem =
      input.price.kind === "stored"
        ? { price: input.price.priceId, quantity: 1 }
        : {
            quantity: 1,
            price_data: {
              currency: "gbp",
              unit_amount: input.price.amountPence,
              recurring: {
                interval: (input.price.interval === "YEAR" ? "year" : "month") as
                  "year" | "month",
              },
              product_data: { name: `${AUDIENCE_NAME[input.audience]} (demo price)` },
            },
          };
    const session = await this.call(() =>
      this.stripe.checkout.sessions.create({
        mode: "subscription",
        line_items: [lineItem],
        ...(input.customerId
          ? { customer: input.customerId }
          : { customer_email: input.email }),
        client_reference_id: input.profileId,
        subscription_data: {
          metadata: { profileId: input.profileId, audience: input.audience },
        },
        metadata: { profileId: input.profileId, audience: input.audience },
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      }),
    );
    if (!session.url) throw new BillingUnavailableError("no_checkout_url");
    return { url: session.url };
  }

  /** Embedded Checkout: the same subscription session, mounted in the popup. */
  async createEmbeddedCheckoutSession(input: {
    profileId: string;
    audience: SubscriptionAudience;
    email: string;
    customerId: string | null;
    price:
      | { kind: "stored"; priceId: string }
      | { kind: "demo"; amountPence: number; interval: BillingInterval };
    returnUrl: string;
  }) {
    const lineItem =
      input.price.kind === "stored"
        ? { price: input.price.priceId, quantity: 1 }
        : {
            quantity: 1,
            price_data: {
              currency: "gbp",
              unit_amount: input.price.amountPence,
              recurring: {
                interval: (input.price.interval === "YEAR" ? "year" : "month") as
                  "year" | "month",
              },
              product_data: { name: `${AUDIENCE_NAME[input.audience]} (demo price)` },
            },
          };
    const session = await this.call(() =>
      this.stripe.checkout.sessions.create({
        mode: "subscription",
        ui_mode: "embedded_page",
        line_items: [lineItem],
        ...(input.customerId
          ? { customer: input.customerId }
          : { customer_email: input.email }),
        client_reference_id: input.profileId,
        subscription_data: {
          metadata: { profileId: input.profileId, audience: input.audience },
        },
        metadata: { profileId: input.profileId, audience: input.audience },
        return_url: input.returnUrl,
      }),
    );
    if (!session.client_secret) throw new BillingUnavailableError("no_client_secret");
    return { clientSecret: session.client_secret };
  }

  async createPortalSession(input: { customerId: string; returnUrl: string }) {
    const session = await this.call(() =>
      this.stripe.billingPortal.sessions.create({
        customer: input.customerId,
        return_url: input.returnUrl,
      }),
    );
    return { url: session.url };
  }

  // ── ADR-087: solicitor fees (Stripe Connect, paid straight to the firm) ──

  async createPayoutAccount(input: { firmId: string; firmName: string; email: string }) {
    const account = await this.call(() =>
      this.stripe.accounts.create({
        type: "express",
        country: "GB",
        email: input.email,
        business_type: "company",
        business_profile: { name: input.firmName },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: { firmId: input.firmId, purpose: SOLICITOR_FEE_PURPOSE },
      }),
    );
    return { accountId: account.id };
  }

  async createPayoutOnboardingLink(input: {
    accountId: string;
    refreshUrl: string;
    returnUrl: string;
  }) {
    const link = await this.call(() =>
      this.stripe.accountLinks.create({
        account: input.accountId,
        refresh_url: input.refreshUrl,
        return_url: input.returnUrl,
        type: "account_onboarding",
      }),
    );
    return { url: link.url };
  }

  async getPayoutAccountStatus(accountId: string) {
    const account = await this.call(() => this.stripe.accounts.retrieve(accountId));
    return {
      payoutsEnabled:
        account.charges_enabled === true &&
        account.payouts_enabled === true &&
        account.capabilities?.transfers === "active",
    };
  }

  async createFeeCheckoutSession(input: {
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
  }) {
    const metadata = {
      purpose: SOLICITOR_FEE_PURPOSE,
      invoiceId: input.invoiceId,
      projectId: input.projectId,
      profileId: input.payerProfileId,
    };
    const session = await this.call(() =>
      this.stripe.checkout.sessions.create(
        {
          mode: "payment",
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "gbp",
                unit_amount: input.amountPence,
                product_data: { name: input.description },
              },
            },
          ],
          customer_email: input.payerEmail,
          client_reference_id: input.payerProfileId,
          // The firm is the merchant and receives the whole amount; PropLink
          // takes no application fee (OD-41: no referral fees).
          payment_intent_data: {
            on_behalf_of: input.destinationAccountId,
            transfer_data: { destination: input.destinationAccountId },
            metadata,
          },
          metadata,
          expires_at: Math.floor(input.expiresAt.getTime() / 1000),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
        },
        // A retried request never opens a second Checkout for the same start.
        { idempotencyKey: `fee-${input.invoiceId}-${input.expiresAt.getTime()}` },
      ),
    );
    if (!session.url) throw new BillingUnavailableError("no_checkout_url");
    return { sessionId: session.id, url: session.url };
  }

  async refundFeePayment(input: { paymentRef: string; invoiceId: string }) {
    const refund = await this.call(() =>
      this.stripe.refunds.create(
        {
          payment_intent: input.paymentRef,
          // Takes the money back from the firm's account too.
          reverse_transfer: true,
          metadata: { purpose: SOLICITOR_FEE_PURPOSE, invoiceId: input.invoiceId },
        },
        { idempotencyKey: `fee-refund-${input.invoiceId}` },
      ),
    );
    return { refundRef: refund.id };
  }

  parseWebhook(rawBody: string, headers: Headers): BillingEvent {
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(
        rawBody,
        headers.get("stripe-signature") ?? "",
        this.webhookSecret,
      );
    } catch {
      throw new BillingSignatureError();
    }
    return {
      id: event.id,
      type: event.type,
      created: new Date(event.created * 1000),
      data: normalise(event),
    };
  }
}

function normalise(event: Stripe.Event): BillingEventData {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (
        session.mode === "payment" &&
        session.metadata?.purpose === SOLICITOR_FEE_PURPOSE
      ) {
        return {
          kind: "fee_checkout_completed",
          sessionId: session.id,
          invoiceId: session.metadata.invoiceId ?? null,
          paymentRef: id(session.payment_intent),
          amountPence: session.amount_total ?? 0,
          paid: session.payment_status === "paid",
        };
      }
      if (session.mode !== "subscription") return { kind: "ignored" };
      return {
        kind: "checkout_completed",
        profileId: session.client_reference_id ?? session.metadata?.profileId ?? null,
        customerId: id(session.customer),
        subscriptionId: id(session.subscription),
      };
    }
    case "checkout.session.expired": {
      const session = event.data.object;
      if (session.metadata?.purpose !== SOLICITOR_FEE_PURPOSE) return { kind: "ignored" };
      return {
        kind: "fee_checkout_expired",
        sessionId: session.id,
        invoiceId: session.metadata.invoiceId ?? null,
      };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const subscription = event.data.object;
      const item = subscription.items.data[0];
      return {
        kind: "subscription",
        subscriptionId: subscription.id,
        customerId: id(subscription.customer) ?? "",
        profileId: subscription.metadata?.profileId ?? null,
        audience: toAudience(subscription.metadata?.audience),
        status: toSubscriptionStatus(
          event.type === "customer.subscription.deleted"
            ? "canceled"
            : subscription.status,
        ),
        priceId: item?.price.id ?? "",
        currentPeriodEnd: item?.current_period_end
          ? new Date(item.current_period_end * 1000)
          : null,
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
      };
    }
    case "invoice.payment_failed":
    case "invoice.paid": {
      const invoice = event.data.object;
      const subscriptionId = id(invoice.parent?.subscription_details?.subscription);
      return event.type === "invoice.paid"
        ? { kind: "invoice_paid", subscriptionId }
        : { kind: "invoice_failed", subscriptionId, customerId: id(invoice.customer) };
    }
    default:
      return { kind: "ignored" };
  }
}
