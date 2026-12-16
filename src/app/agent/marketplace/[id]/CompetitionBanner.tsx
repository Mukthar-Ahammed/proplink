import Link from "next/link";

import type { AgentCompetitionView } from "@/services/landlord/agentCompetition";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});

const count = (offers: number) =>
  offers === 0
    ? "No agents have offered yet"
    : offers === 1
      ? "1 agent has offered"
      : `${offers} agents have offered`;

/**
 * Where the Agent stands in the round (Brief v3.0 §4 step 2, §7; ADR-092):
 * the deadline and a live count while offers are open; their own score, rank
 * and breakdown once it is scored. Never another agent's figures.
 */
export function CompetitionBanner({
  competition,
  hasOffer,
}: {
  competition: AgentCompetitionView;
  hasOffer: boolean;
}) {
  if (competition.phase === "legacy") return null;
  const own = competition.own;
  return (
    <section
      aria-label="Agent competition"
      data-testid="competition-banner"
      className="rounded-2xl border border-line bg-white p-5 text-sm text-body"
    >
      {competition.phase === "open" ? (
        <>
          <p className="font-semibold text-primary">
            Offers close {WHEN.format(competition.closesAt)} (UK time)
          </p>
          <p className="mt-1">
            {count(competition.offers)}.{" "}
            {hasOffer
              ? "You can edit your offer until then."
              : "Send your fee, valuation and timeline before then; no visit is needed first."}
          </p>
        </>
      ) : (
        <>
          <p className="font-semibold text-primary">
            Offers have closed.{" "}
            {count(competition.offers)
              .replace("have offered", "are in the running")
              .replace("has offered", "is in the running")}
            .
          </p>
          {own ? (
            <>
              <p className="mt-1">
                Your score:{" "}
                <span className="font-semibold text-primary tabular-nums">
                  {own.total} out of 100
                </span>
                , ranked {own.rank} of {own.entries}.
              </p>
              <table className="mt-3 w-full max-w-md text-left">
                <caption className="sr-only">How your score is made up</caption>
                <thead>
                  <tr className="border-b border-line text-xs text-muted">
                    <th scope="col" className="py-1.5 pr-3 font-medium">
                      Factor
                    </th>
                    <th scope="col" className="py-1.5 pr-3 font-medium">
                      Your mark
                    </th>
                    <th scope="col" className="py-1.5 font-medium">
                      Points
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {own.breakdown.map((part) => (
                    <tr key={part.key} className="border-b border-line">
                      <th scope="row" className="py-1.5 pr-3 font-normal">
                        {part.label}
                      </th>
                      <td className="py-1.5 pr-3 tabular-nums">{part.score} / 100</td>
                      <td className="py-1.5 tabular-nums">
                        {part.points} of {part.weight}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p className="mt-1">You did not send an offer in this round.</p>
          )}
          <p className="mt-3">
            {competition.shortlisted
              ? "The landlord shortlisted you. Request your free valuation visit on the Site visit tab."
              : own
                ? "The landlord may shortlist up to three agents for a visit, then chooses one."
                : null}
          </p>
        </>
      )}
      <p className="mt-3">
        <Link href="/how-scoring-works" className="font-semibold text-accent underline">
          How scoring works
        </Link>
      </p>
    </section>
  );
}
