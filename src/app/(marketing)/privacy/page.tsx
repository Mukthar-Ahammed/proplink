import Link from "next/link";

export const metadata = { title: "Privacy Policy" };

// PLACEHOLDER — final GDPR-compliant text arrives from the solicitor (H6.3)
// before launch. Structure mirrors what the final policy must cover.
export default function PrivacyPage() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <h1 className="text-3xl font-bold text-primary">Privacy Policy</h1>
      <p className="mt-2 text-sm text-warning">
        Draft placeholder — the final solicitor-approved policy replaces this before
        launch (human task H6.3).
      </p>
      <div className="mt-8 space-y-6 text-sm leading-6 text-body">
        <section>
          <h2 className="font-semibold text-secondary">What we collect</h2>
          <p>
            Account details (name, email, role), listing and transaction data you create,
            and — for investors — identity-verification (KYC) records required by UK
            anti-money-laundering law.
          </p>
        </section>
        <section>
          <h2 className="font-semibold text-secondary">How long we keep it</h2>
          <p>
            Account data until you delete your account. KYC records are retained for 5
            years as required by UK AML regulations, even after account erasure.
            Proposals, bids, offers and their scores are kept with the project for 6
            years. Proof of funds documents from people who were not chosen are reviewed
            for deletion 90 days after the decision. Notification settings for a device
            that has not been used for 180 days are deleted.
          </p>
        </section>
        <section>
          <h2 className="font-semibold text-secondary">Automatic decisions</h2>
          <p>
            PropLink ranks Agent proposals, Lead Investor proposals, Solicitor bids and
            Co-Investor offers automatically, using the published rules on the{" "}
            <Link href="/how-scoring-works" className="text-accent underline">
              how scoring works
            </Link>{" "}
            page. The ranking uses what you entered (for example your fee, return or
            timeline), your reviews on PropLink and any upheld complaint. You can see your
            own score for every factor under &ldquo;Your results&rdquo; in your account,
            and ask for a person at PropLink to review any result. An Admin can change an
            automatic winner and must record the reason. A Landlord always chooses their
            own Agent from the shortlist, and an Admin appoints every Solicitor.
          </p>
        </section>
        <section>
          <h2 className="font-semibold text-secondary">Calls and drafting help</h2>
          <p>
            Calls booked in chat are not recorded. We keep when a call was booked and who
            joined. Messages are checked automatically for phone numbers, email addresses
            and links so that an Admin can review them. When a Solicitor uses drafting
            help, the project figures are sent to our AI provider without anyone&apos;s
            name, and the Solicitor checks and approves the text before it is used.
          </p>
        </section>
        <section>
          <h2 className="font-semibold text-secondary">Your rights</h2>
          <p>
            You can request a copy of your data or erase your account from your account
            settings. Erasure anonymises your personal details immediately; legally
            retained records are kept in anonymised form.
          </p>
        </section>
        <section>
          <h2 className="font-semibold text-secondary">Cookies</h2>
          <p>
            Essential cookies keep you signed in. Analytics cookies are set only with
            consent via the cookie banner.
          </p>
        </section>
      </div>
    </main>
  );
}
