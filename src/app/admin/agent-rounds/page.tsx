import Link from "next/link";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ActionButton } from "@/components/projects/ActionButton";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import {
  agentRoundsForAdmin,
  type AdminAgentRound,
} from "@/services/landlord/agentCompetition";

import { overrideAgentRoundAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Agent rounds | PropLink" };

const box =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

function status(round: AdminAgentRound): string {
  if (round.phase === "open") {
    return `taking offers until ${formatLondon(round.closesAt)} · ${round.offers} so far`;
  }
  if (round.phase === "ended") {
    return `ended ${round.endedAt ? formatLondon(round.endedAt) : ""}`;
  }
  return `scored ${round.closedAt ? formatLondon(round.closedAt) : ""} · landlord choosing`;
}

/**
 * Agent competition rounds (Brief v3.0 §4 step 2, §7; ADR-092, ADR-110):
 * the full scored table of every live round and those ended in the last 30
 * days, and the one-time change of the top-ranked agent, with a reason.
 * Appeals about these rounds are decided on /admin/lead-competitions.
 */
export default async function AdminAgentRoundsPage() {
  await requireAdminPagePermission("PROJECT_OVERSIGHT");
  const rounds = await agentRoundsForAdmin();
  const openAppeals = rounds.reduce((sum, round) => sum + round.appeals.open, 0);

  return (
    <div className="space-y-8">
      <AdminPageHeader
        title="Agent rounds"
        description="Every agent competition with its scores. Change which agent a round ranks first, with a reason; the landlord still chooses."
      />

      {openAppeals > 0 && (
        <p className="rounded-2xl border border-warning/30 bg-warning/5 p-4 text-sm text-body">
          {openAppeals} open appeal{openAppeals === 1 ? "" : "s"} about these rounds.
          Decide them on{" "}
          <Link
            href="/admin/lead-competitions"
            className="font-semibold text-accent underline"
          >
            the appeals queue
          </Link>
          ; if one is upheld, change the round&apos;s top-ranked agent here.
        </p>
      )}

      <Card>
        <CardBody>
          <CardTitle>Rounds ({rounds.length})</CardTitle>
          {rounds.length === 0 ? (
            <p className="mt-4 text-sm text-muted">
              No agent rounds in the last 30 days.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-line" data-testid="agent-rounds">
              {rounds.map((round) => {
                const standing = round.entries.filter((entry) => entry.open);
                const reviewable =
                  round.phase === "closed" && !round.review && standing.length > 1;
                return (
                  <li key={round.id} className="space-y-3 py-5 text-sm">
                    <p>
                      <Link
                        href={`/admin/landlord-listings/${round.listingId}`}
                        className="font-semibold text-primary hover:text-accent"
                      >
                        {round.listingTitle}
                      </Link>
                      <span className="text-muted">
                        {" "}
                        · {round.city ?? "No town"} · {round.landlordName} ·{" "}
                        {status(round)}
                        {round.appeals.total > 0
                          ? ` · appeals: ${round.appeals.open} open of ${round.appeals.total}`
                          : ""}
                      </span>
                    </p>

                    {round.entries.length > 0 && (
                      <ol className="space-y-1">
                        {round.entries.map((entry) => (
                          <li key={entry.proposalId}>
                            <span className="tabular-nums">{entry.rank}.</span>{" "}
                            <span className="font-semibold text-primary">
                              {entry.agentName}
                            </span>{" "}
                            {entry.total} / 100
                            {entry.tied ? " (tied)" : ""}
                            {entry.penalised ? " · ranked last: upheld complaint" : ""}
                            {entry.open ? "" : " · no longer open"}
                            {entry.shortlisted ? " · shortlisted" : ""}
                            {round.scoredWinner === entry.proposalId
                              ? " · scored first"
                              : ""}
                            {round.review?.proposalId === entry.proposalId
                              ? " · PropLink's pick after review"
                              : ""}
                          </li>
                        ))}
                      </ol>
                    )}

                    {round.review && (
                      <p className="text-muted">
                        Reviewed {formatLondon(round.review.at)}: {round.review.reason}
                      </p>
                    )}

                    {reviewable && (
                      <ActionButton
                        action={overrideAgentRoundAction}
                        hidden={{ roundId: round.id }}
                        label="Rank this agent first instead"
                        tone="secondary"
                      >
                        <label className="block text-sm font-medium text-primary">
                          Agent
                          <select name="proposalId" required className={box}>
                            {standing
                              .filter((entry) => entry.proposalId !== round.scoredWinner)
                              .map((entry) => (
                                <option key={entry.proposalId} value={entry.proposalId}>
                                  {entry.agentName} (rank {entry.rank})
                                </option>
                              ))}
                          </select>
                        </label>
                        <label className="block text-sm font-medium text-primary">
                          Reason (kept with the result and the audit log; members do not
                          see it)
                          <textarea
                            name="reason"
                            required
                            minLength={10}
                            maxLength={2000}
                            rows={2}
                            className={box}
                          />
                        </label>
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
