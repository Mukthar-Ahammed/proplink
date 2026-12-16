import { ActionButton } from "@/components/projects/ActionButton";
import { formatLondon } from "@/lib/londonTime";
import { formatPounds } from "@/services/projects/shares";
import type { solicitorRoundForParty } from "@/services/projects/solicitorCompetition";

import { solicitorConflictAction } from "./solicitorRoundActions";

type Round = NonNullable<Awaited<ReturnType<typeof solicitorRoundForParty>>>;

/**
 * ADR-099: what the Lead Investor and the Agent see of the Solicitor round.
 * A count while bids are sealed; then the firm ranked first with its
 * confirmed fee, and a way to raise a conflict before PropLink appoints.
 */
export function SolicitorRoundPanel({
  round,
  projectId,
}: {
  round: Round;
  projectId: string;
}) {
  return (
    <div
      className="rounded-2xl border border-line bg-white p-5 text-sm text-body"
      data-testid="solicitor-round"
    >
      <p className="font-semibold text-primary">Choosing the project Solicitor</p>
      {round.phase === "open" || !round.winner ? (
        <p className="mt-1">
          Approved Solicitors covering this area are bidding a fixed fee. {round.bids}{" "}
          {round.bids === 1 ? "bid" : "bids"} so far; bids stay sealed until{" "}
          {formatLondon(round.closesAt)}. Fee and reviews decide.
        </p>
      ) : (
        <>
          <p className="mt-1" data-testid="solicitor-round-winner">
            Ranked first: <span className="font-semibold">{round.winner.firm}</span> ·{" "}
            {formatPounds(round.winner.feeGBP)} fixed fee +{" "}
            {formatPounds(round.winner.disbursementsGBP)} disbursements
            {round.winner.disbursementsNote ? ` (${round.winner.disbursementsNote})` : ""}
            . PropLink appoints them next.
          </p>
          {round.winner.conflictRaised ? (
            <p className="mt-2 text-muted">
              A conflict was raised; PropLink is reviewing it.
            </p>
          ) : (
            <div className="mt-3">
              <ActionButton
                action={solicitorConflictAction}
                hidden={{ projectId }}
                label="Raise a conflict"
                tone="secondary"
              >
                <textarea
                  name="note"
                  required
                  minLength={3}
                  maxLength={1000}
                  rows={2}
                  placeholder="What is the conflict? (for example, the firm acts for the seller)"
                  aria-label="Describe the conflict"
                  className="w-full max-w-xl rounded-lg border border-line px-2 py-1 text-sm"
                />
              </ActionButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
