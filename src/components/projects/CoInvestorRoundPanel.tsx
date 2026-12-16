import { Panel } from "@/components/portal/Detail";
import { ActionButton } from "@/components/projects/ActionButton";
import { CoInvestorOfferForm } from "@/components/projects/CoInvestorOfferForm";
import { formatLondon } from "@/lib/londonTime";
import type { CoInvestorRoundView } from "@/services/projects/coInvestorCompetition";
import { formatPounds } from "@/services/projects/shares";

import { withdrawCoInvestorOfferAction } from "@/app/investor/projects/coInvestorActions";

const STATUS: Record<string, string> = {
  SUBMITTED: "In the round (sealed)",
  ACCEPTED: "Accepted",
  NOT_CHOSEN: "Not accepted",
  EXCLUDED: "Removed by PropLink",
  WITHDRAWN: "Withdrawn",
};

const PROOF: Record<string, string> = {
  NONE: "no proof of funds sent",
  PENDING: "proof of funds waiting for PropLink's check",
  APPROVED: "proof of funds checked",
  REJECTED: "proof of funds not accepted",
};

const percent = (basisPoints: number) =>
  `${(basisPoints / 100).toFixed(2).replace(/\.00$/, "")}%`;

/**
 * The Co-Investor round on the investor's project page (Brief §4 step 9,
 * §7; ADR-103). Co-Investors send a sealed offer and, once the round is
 * decided, see how it was scored. The Lead sees the count and what was
 * accepted, without names (ADR-079).
 */
export function CoInvestorRoundPanel({
  view,
  projectId,
  kycApproved,
}: {
  view: CoInvestorRoundView;
  projectId: string;
  kycApproved: boolean;
}) {
  const mine = view.myOffer;
  const canOffer =
    !view.isLead &&
    view.phase === "open" &&
    kycApproved &&
    (!mine || mine.status === "SUBMITTED" || mine.status === "NOT_CHOSEN");

  return (
    <Panel
      title={view.isLead ? "Co-Investor offers" : "Co-Investor round"}
      tone={canOffer && !mine ? "attention" : "default"}
      testId="co-investor-round"
      description={
        view.phase === "open"
          ? `${view.offerCount} ${view.offerCount === 1 ? "offer" : "offers"} so far · ${formatPounds(view.remainingGBP)} still needed · offers stay sealed until ${view.closesAt ? formatLondon(view.closesAt) : "the window closes"}.`
          : view.phase === "funded"
            ? "The funding target is met."
            : view.phase === "waiting_for_lead"
              ? "Offers open once the Lead Investor has pledged."
              : "No round is open at the moment."
      }
    >
      <p className="text-xs text-muted">
        Offers are ranked by the published formula: amount offered, the lower profit share
        asked, reviews and checked proof of funds. The best fill the target from the top;
        the last one may be part-filled.
      </p>

      {view.isLead && view.accepted.length > 0 && (
        <ul
          className="mt-3 space-y-1 text-sm text-body"
          data-testid="co-investor-accepted"
        >
          {view.accepted.map((row, index) => (
            <li key={index}>
              Co-Investor {index + 1}: {formatPounds(row.amountGBP)} · asks{" "}
              {percent(row.shareBasisPoints)} of the profit
            </li>
          ))}
        </ul>
      )}

      {mine && (
        <div
          className="mt-3 rounded-lg bg-surface p-3 text-sm text-body"
          data-testid="my-co-investor-offer"
        >
          <p>
            <span className="font-semibold">{STATUS[mine.status]}</span> ·{" "}
            {formatPounds(mine.amountGBP)} · asks {percent(mine.shareBasisPoints)} of the
            profit · {PROOF[mine.proofStatus]}
          </p>
          {mine.acceptedGBP !== null && mine.acceptedGBP < mine.amountGBP && (
            <p className="mt-1">
              Part-filled: {formatPounds(mine.acceptedGBP)} accepted.
            </p>
          )}
          {mine.statusReason && <p className="mt-1 text-muted">{mine.statusReason}</p>}
          {mine.result && (
            <p className="mt-1 text-xs text-muted" data-testid="my-co-investor-score">
              Ranked {mine.result.rank} · {mine.result.total.toFixed(2)} points (
              {mine.result.breakdown
                .map((factor) => `${factor.label} ${factor.points.toFixed(2)}`)
                .join(", ")}
              )
            </p>
          )}
          {mine.status === "SUBMITTED" && view.phase === "open" && (
            <div className="mt-2">
              <ActionButton
                action={withdrawCoInvestorOfferAction}
                hidden={{ projectId }}
                label="Withdraw offer"
                tone="secondary"
              />
            </div>
          )}
        </div>
      )}

      {canOffer && (
        <div className="mt-4">
          <CoInvestorOfferForm
            projectId={projectId}
            initial={
              mine && mine.status === "SUBMITTED"
                ? {
                    amount: (Number(mine.amountGBP) / 100).toString(),
                    sharePercent: (mine.shareBasisPoints / 100).toString(),
                    hasProof: mine.proofStatus !== "NONE",
                  }
                : null
            }
          />
        </div>
      )}
      {!view.isLead && view.phase === "open" && !kycApproved && (
        <p className="mt-3 text-sm text-body">
          Verify your identity (KYC) to make an offer.
        </p>
      )}
    </Panel>
  );
}
