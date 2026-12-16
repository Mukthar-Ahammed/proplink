import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionButton } from "@/components/projects/ActionButton";
import { auth } from "@/lib/auth";
import { myScoredResults } from "@/services/scoring/myResults";

import { resultAppealAction } from "./actions";

export const metadata = { title: "Your results" };

const WHEN = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/London",
});

const APPEAL: Record<string, string> = {
  OPEN: "You appealed this result. PropLink will reply.",
  UPHELD: "Your appeal was upheld.",
  REJECTED: "Your appeal was not upheld.",
};

/**
 * Brief v3.0 §7 and §14 (ADR-108): every automatic result a member has had,
 * with how it was worked out and a way to ask a person to look again.
 */
export default async function AccountResultsPage() {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=/account/results");
  const results = await myScoredResults(session.user.authUserId);

  return (
    <main className="mx-auto w-full max-w-3xl space-y-8 px-4 py-10 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold text-primary">Your results</h1>
        <p className="mt-2 text-sm text-muted">
          PropLink ranks proposals, bids and offers automatically, using published rules.
          Here is every result of yours, with the score for each factor. You never see
          anyone else&apos;s figures. If you think a result is wrong, you can ask for a
          person at PropLink to review it, once per result.{" "}
          <Link href="/how-scoring-works" className="text-accent underline">
            How scoring works
          </Link>
        </p>
      </header>

      {results.length === 0 ? (
        <p className="text-sm text-muted">You have no automatic results yet.</p>
      ) : (
        <ul className="space-y-6" data-testid="scored-results">
          {results.map((item) => (
            <li key={item.runId} className="rounded-lg border border-line bg-white p-4">
              <h2 className="text-base font-semibold text-primary">
                {item.competitionLabel} ranking · {WHEN.format(item.decidedAt)}
              </h2>
              <p className="mt-1 text-sm text-body">
                You ranked {item.result.rank} of {item.entries} with a score of{" "}
                {item.result.total.toFixed(2)} out of 100.{" "}
                {item.won ? "You were chosen." : "You were not chosen."}
                {item.overridden && " A PropLink Admin changed the automatic winner."}
                {item.result.penalised &&
                  " An upheld complaint placed you behind entries without one."}
                {item.result.tied &&
                  " Your score tied with another entry; the order came from the tie-break rule."}
              </p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">
                    How your score was worked out, factor by factor
                  </caption>
                  <thead className="text-muted">
                    <tr>
                      <th scope="col" className="py-1 pr-3 font-medium">
                        Factor
                      </th>
                      <th scope="col" className="py-1 pr-3 font-medium">
                        Weight
                      </th>
                      <th scope="col" className="py-1 pr-3 font-medium">
                        Your score
                      </th>
                      <th scope="col" className="py-1 font-medium">
                        Points
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.result.breakdown.map((factor) => (
                      <tr key={factor.key} className="border-t border-line align-top">
                        <th scope="row" className="py-1 pr-3 font-normal text-body">
                          {factor.label}
                          {item.factorHelp[factor.key] && (
                            <span className="block text-xs text-muted">
                              {item.factorHelp[factor.key]}
                            </span>
                          )}
                        </th>
                        <td className="py-1 pr-3">{factor.weight}%</td>
                        <td className="py-1 pr-3">{factor.score.toFixed(2)}</td>
                        <td className="py-1">{factor.points.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {item.appeal ? (
                <p className="mt-3 text-sm text-body" data-testid="appeal-status">
                  {APPEAL[item.appeal.status] ?? "You appealed this result."}
                  {item.appeal.decisionNote &&
                    ` PropLink said: ${item.appeal.decisionNote}`}
                </p>
              ) : (
                !item.won && (
                  <div className="mt-3">
                    <ActionButton
                      action={resultAppealAction}
                      hidden={{ runId: item.runId }}
                      label="Ask for a review"
                      tone="secondary"
                    >
                      <label className="mb-2 block text-sm font-medium text-primary">
                        Why the result is wrong
                        <textarea
                          name="reason"
                          required
                          minLength={20}
                          maxLength={4000}
                          rows={3}
                          className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body"
                        />
                      </label>
                    </ActionButton>
                  </div>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
