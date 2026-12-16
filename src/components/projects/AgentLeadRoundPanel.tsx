import { Panel } from "@/components/portal/Detail";
import { formatPounds } from "@/services/projects/shares";
import type { AgentLeadRound } from "@/services/projects/leadCompetition";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});

const STATUS: Record<string, string> = {
  SUBMITTED: "Ranked",
  EXCLUDED: "Not in the running",
  OFFERED: "Offered the lead",
  CONFIRMED: "Lead Investor",
  DECLINED: "Declined",
  LAPSED: "Offer lapsed",
  WITHDRAWN: "Withdrawn",
};

/**
 * The project Agent's view of the Lead round (ADR-097): a count while
 * proposals are sealed; afterwards the ranked proposals, without names.
 */
export function AgentLeadRoundPanel({ round }: { round: AgentLeadRound }) {
  return (
    <Panel
      title="Lead Investor proposals"
      testId="agent-lead-round"
      description={
        round.phase === "open"
          ? `Sealed until ${WHEN.format(round.closesAt)} (UK time). ${round.proposals} proposal${round.proposals === 1 ? "" : "s"} so far.`
          : round.phase === "checking_funds"
            ? "Closed. PropLink is checking proof of funds before ranking."
            : "Closed and ranked. PropLink offers the lead to the best proposal with checked funds."
      }
    >
      {round.ranked.length > 0 && (
        <ol className="divide-y divide-line text-sm">
          {round.ranked.map((row) => (
            <li key={row.label} className="py-3">
              <p className="font-semibold text-primary">
                {row.label}: {row.total} / 100 · {STATUS[row.status] ?? row.status}
              </p>
              <p className="mt-0.5 text-muted">
                Budget {formatPounds(row.budgetGBP)} · {row.timelineWeeks} weeks ·{" "}
                {row.coInvestorShareBasisPoints / 100}% to co-investors
              </p>
              <p className="mt-1 whitespace-pre-line text-body">{row.plan}</p>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
