"use server";

import { randomUUID } from "node:crypto";

import { redirect } from "next/navigation";

import { getServerEnv } from "@/env";
import { requireUser } from "@/lib/authz";
import { isMockBillingAvailable } from "@/services/billing";
import { mockBillingEvent, readMockToken } from "@/services/billing/mockBillingProvider";
import { processBillingWebhook } from "@/services/billing/subscriptions";

/**
 * Development-only stand-ins for Stripe's hosted firm set-up and solicitor
 * fee Checkout (ADR-087). A payment travels as a signed mock webhook through
 * the same handler as Stripe, so the app changes exactly as it would live.
 */

async function currentUser() {
  if (!isMockBillingAvailable()) throw new Error("Mock billing is not available");
  const authz = await requireUser();
  if (!authz.ok) throw new Error("Sign in first");
  return authz.session.user;
}

/** Only back to this app: the signed token's URL, on our own origin. */
function sameOrigin(target: string | undefined, fallback: string): string {
  const origin = getServerEnv().APP_ORIGIN ?? "http://localhost:3000";
  if (!target) return fallback;
  try {
    const url = new URL(target, origin);
    return url.origin === new URL(origin).origin
      ? `${url.pathname}${url.search}`
      : fallback;
  } catch {
    return fallback;
  }
}

export async function mockPayoutSetupAction(formData: FormData): Promise<void> {
  await currentUser();
  const data = readMockToken(String(formData.get("token") ?? ""));
  if (!data?.accountId) throw new Error("Invalid set-up link");
  redirect(sameOrigin(data.returnUrl, "/solicitor"));
}

export async function mockFeeCheckoutAction(formData: FormData): Promise<void> {
  const user = await currentUser();
  const data = readMockToken(String(formData.get("token") ?? ""));
  if (!data?.sessionId || data.profileId !== user.authUserId) {
    throw new Error("Invalid checkout");
  }
  if (formData.get("outcome") !== "pay") {
    redirect(sameOrigin(data.cancelUrl, "/investor/projects"));
  }
  const { rawBody, headers } = mockBillingEvent({
    type: "checkout.session.completed",
    data: {
      kind: "fee_checkout_completed",
      sessionId: data.sessionId,
      invoiceId: data.invoiceId ?? null,
      paymentRef: `pi_mock_${randomUUID()}`,
      amountPence: Number(data.amount),
      paid: true,
    },
  });
  const result = await processBillingWebhook(rawBody, headers);
  if (result.status !== 200) throw new Error("Mock webhook rejected");
  redirect(sameOrigin(data.successUrl, "/investor/projects"));
}
