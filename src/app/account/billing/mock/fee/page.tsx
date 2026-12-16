import { notFound, redirect } from "next/navigation";

import { SubmitButton } from "@/components/ui/submit-button";
import { auth } from "@/lib/auth";
import { isMockBillingAvailable } from "@/services/billing";
import { readMockToken } from "@/services/billing/mockBillingProvider";

import { mockFeeCheckoutAction, mockPayoutSetupAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Mock solicitor payment", robots: { index: false } };

const PRIMARY =
  "w-full rounded-full bg-accent px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-accent-strong";
const SECONDARY =
  "w-full rounded-full border border-line px-5 py-3 text-sm font-semibold text-primary transition-colors hover:border-accent hover:text-accent";

const pounds = (pence: number) =>
  `£${(pence / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 })}`;

/**
 * Development-only stand-in for Stripe's hosted firm set-up and the
 * solicitor fee Checkout (ADR-087). 404 unless the mock billing provider is
 * active outside production.
 */
export default async function MockFeePage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string; onboard?: string }>;
}) {
  if (!isMockBillingAvailable()) notFound();
  const session = await auth();
  if (!session?.user) redirect("/login");
  const { checkout, onboard } = await searchParams;
  const token = checkout ?? onboard ?? "";
  const data = readMockToken(token);
  if (!data) notFound();

  return (
    <main className="mx-auto max-w-xl px-4 py-16">
      <p className="text-xs font-semibold tracking-wide text-warning uppercase">
        Test page: Stripe is not connected yet
      </p>
      {checkout ? (
        <div className="mt-4 space-y-4 rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-8">
          <h1 className="text-xl font-bold text-primary">
            Pay the solicitor&apos;s invoice
          </h1>
          <p className="text-sm text-muted">{data.description}</p>
          <p className="text-3xl font-semibold text-primary" data-testid="fee-amount">
            {pounds(Number(data.amount))}
          </p>
          <p className="text-xs text-muted">
            The payment goes straight to the law firm&apos;s account. PropLink takes
            nothing and never sees card details.
          </p>
          <form action={mockFeeCheckoutAction} className="space-y-3">
            <input type="hidden" name="token" value={token} />
            <SubmitButton name="outcome" value="pay" className={PRIMARY}>
              Pay (test, no charge)
            </SubmitButton>
            <SubmitButton name="outcome" value="cancel" className={SECONDARY}>
              Cancel and go back
            </SubmitButton>
          </form>
        </div>
      ) : (
        <div className="mt-4 space-y-4 rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-8">
          <h1 className="text-xl font-bold text-primary">Set up card payments</h1>
          <p className="text-sm text-muted">
            With Stripe connected, the firm confirms its details and bank account here.
            The test account is ready straight away.
          </p>
          <form action={mockPayoutSetupAction}>
            <input type="hidden" name="token" value={token} />
            <SubmitButton className={PRIMARY}>Finish set-up (test)</SubmitButton>
          </form>
        </div>
      )}
    </main>
  );
}
