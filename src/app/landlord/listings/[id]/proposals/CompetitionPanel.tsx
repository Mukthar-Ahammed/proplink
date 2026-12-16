import Link from "next/link";

import { Panel } from "@/components/portal/Detail";
import { Badge } from "@/components/ui/badge";
import type { OwnerCompetition } from "@/services/landlord/agentCompetition";

import { ShortlistButton } from "./ShortlistButton";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});

export type ScoredAgent = { proposalId: string; name: string; open: boolean };

/**
 * The agent competition on the Landlord's listing (Brief v3.0 §4 step 2, §7;
 * ADR-092): each offer's score out of 100 with its breakdown, and the
 * shortlist of up to three agents for a free valuation visit.
 */
export function CompetitionPanel({
  competition,
  agents,
  listingId,
}: {
  competition: OwnerCompetition;
  agents: ScoredAgent[];
  listingId: string;
}) {
  if (competition.phase === "legacy") return null;
  const open = competition.phase === "open";
  const rows = agents
    .flatMap((agent) => {
      const score = competition.scores[agent.proposalId];
      return score ? [{ ...agent, score }] : [];
    })
    .sort((a, b) => a.score.rank - b.score.rank);
  const factors = rows[0]?.score.breakdown ?? [];
  const canShortlist = !open && competition.shortlistLeft > 0;

  return (
    <Panel
      testId="competition-panel"
      title={open ? "Agents are competing for your property" : "Scores are in"}
      tone={open ? "default" : "attention"}
      description={
        open ? (
          <>
            Offers close {WHEN.format(competition.closesAt)} (UK time).{" "}
            {competition.offers === 0
              ? "No agent has offered yet."
              : `${competition.offers} agent${competition.offers === 1 ? " has" : "s have"} offered so far.`}{" "}
            Scores can still change as more agents offer. You can shortlist and choose
            once offers close.
          </>
        ) : (
          <>
            Offers have closed. Shortlist up to three agents for a free valuation visit,
            then choose one.{" "}
            {competition.shortlisted.length > 0
              ? `You have shortlisted ${competition.shortlisted.length}; choose from your shortlist.`
              : "You can also choose an agent without shortlisting."}
          </>
        )
      }
    >
      {rows.length > 0 && (
        <div className="-mx-5 overflow-x-auto border-t border-line sm:-mx-6">
          <table className="w-full min-w-[640px] text-left text-sm">
            <caption className="sr-only">
              {open ? "Provisional scores" : "Final scores"} for each agent, out of 100
            </caption>
            <thead className="border-b border-line bg-surface/70 text-xs text-muted">
              <tr>
                <th scope="col" className="px-5 py-3 font-semibold">
                  Rank
                </th>
                <th scope="col" className="px-5 py-3 font-semibold">
                  Agent
                </th>
                <th scope="col" className="px-5 py-3 font-semibold">
                  {open ? "Score so far" : "Score"}
                </th>
                {factors.map((factor) => (
                  <th key={factor.key} scope="col" className="px-5 py-3 font-semibold">
                    {factor.label} (of {factor.weight})
                  </th>
                ))}
                {!open && (
                  <th scope="col" className="px-5 py-3 font-semibold">
                    Shortlist
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => {
                const listed = competition.shortlisted.includes(row.proposalId);
                return (
                  <tr key={row.proposalId} className="align-top">
                    <td className="px-5 py-3 tabular-nums">
                      {row.score.rank}
                      {row.score.tied ? " (tied)" : ""}
                    </td>
                    <th scope="row" className="px-5 py-3 font-semibold text-primary">
                      {row.name}
                      {competition.reviewedPick === row.proposalId && (
                        <span className="mt-1 block">
                          <Badge tone="intel">PropLink&apos;s pick after review</Badge>
                        </span>
                      )}
                    </th>
                    <td className="px-5 py-3 font-semibold text-primary tabular-nums">
                      {row.score.total}
                    </td>
                    {row.score.breakdown.map((part) => (
                      <td key={part.key} className="px-5 py-3 tabular-nums">
                        {part.points}
                      </td>
                    ))}
                    {!open && (
                      <td className="px-5 py-3">
                        {listed ? (
                          <Badge tone="success">Shortlisted</Badge>
                        ) : !row.open ? (
                          <span className="text-muted">No longer open</span>
                        ) : canShortlist ? (
                          <ShortlistButton
                            listingId={listingId}
                            proposalId={row.proposalId}
                            agentName={row.name}
                          />
                        ) : (
                          <span className="text-muted">Shortlist full</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-4 text-sm text-muted">
        The score is a guide worked out the same way for every agent; the choice is yours.{" "}
        <Link href="/how-scoring-works" className="font-semibold text-accent underline">
          How scoring works
        </Link>
      </p>
    </Panel>
  );
}
