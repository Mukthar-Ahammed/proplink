import Link from "next/link";

import { leadAnswerAction, leadAppealAction } from "@/app/investor/projects/leadActions";
import { Panel } from "@/components/portal/Detail";
import { ActionButton } from "@/components/projects/ActionButton";
import { LeadProposalForm } from "@/components/projects/LeadProposalForm";
import { penceToPoundsInput } from "@/components/projects/format";
import type { InvestorLeadRound } from "@/services/projects/leadCompetition";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});

const PROOF: Record<string, string> = {
  PENDING: "Waiting for PropLink to check it",
  APPROVED: "Checked by PropLink",
  REJECTED: "Not accepted",
};

const STATUS: Record<string, string> = {
  SUBMITTED: "In the running",
  WITHDRAWN: "Withdrawn",
  EXCLUDED: "Not in the running",
  OFFERED: "Offered the lead",
  CONFIRMED: "You are the Lead",
  DECLINED: "You declined the offer",
  LAPSED: "The offer lapsed",
};

const count = (n: number) =>
  n === 0 ? "No proposals yet" : n === 1 ? "1 proposal so far" : `${n} proposals so far`;

/**
 * Where the Investor stands in a project's Lead round (Brief v3.0 §4 steps
 * 6-7, §7; ADR-097): the deadline and a live count, their own sealed
 * proposal, the proof-of-funds check, the offer to confirm, and once scored
 * their own rank and breakdown with an appeal. Never anyone else's figures.
 */
export function LeadCompetitionPanel({
  round,
  projectId,
}: {
  round: InvestorLeadRound;
  projectId: string;
}) {
  const mine = round.mine;
  const open = round.phase === "open";
  const offered = round.offerExpiresAt !== null;
  const editable = open && (!mine || mine.status === "SUBMITTED");

  return (
    <Panel
      title="Lead Investor proposals"
      tone={offered || (open && !mine) ? "attention" : "default"}
      testId="lead-competition"
      description={
        open
          ? `Sealed proposals close ${WHEN.format(round.closesAt)} (UK time). ${count(round.proposals)}.`
          : round.phase === "checking_funds"
            ? "Proposals have closed. PropLink is checking proof of funds before ranking."
            : round.phase === "offering"
              ? "Proposals have been ranked and the lead has been offered."
              : round.phase === "decided"
                ? "This round is decided."
                : "This round ended without a Lead; a new round opens."
      }
    >
      <div className="space-y-5 text-sm text-body">
        {offered && round.offerExpiresAt && (
          <div
            className="rounded-xl border border-warning/40 bg-white p-4"
            data-testid="lead-offer"
          >
            <p className="font-semibold text-primary">
              Your proposal ranked first. Confirm by {WHEN.format(round.offerExpiresAt)}{" "}
              (UK time) to become this project&apos;s Lead Investor.
            </p>
            <p className="mt-1">
              As Lead you hold executive authority over budget and scope decisions, and
              pledge your share (at least 10%) first.
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <ActionButton
                action={leadAnswerAction}
                hidden={{ intent: "confirm", projectId }}
                label="Confirm as Lead"
              />
              <ActionButton
                action={leadAnswerAction}
                hidden={{ intent: "decline", projectId }}
                label="Decline"
                tone="secondary"
              />
            </div>
          </div>
        )}

        {mine && (
          <dl
            className="grid gap-x-6 gap-y-2 sm:grid-cols-2"
            data-testid="my-lead-proposal"
          >
            <div>
              <dt className="text-xs text-muted">Status</dt>
              <dd className="font-medium text-primary">{STATUS[mine.status]}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Proof of funds</dt>
              <dd className="font-medium text-primary" data-testid="proof-status">
                {PROOF[mine.proofStatus]}
                {mine.proofStatus === "REJECTED" && mine.proofReason
                  ? `: ${mine.proofReason}`
                  : ""}
              </dd>
            </div>
            {mine.statusReason && mine.status !== "SUBMITTED" && (
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">Reason</dt>
                <dd>{mine.statusReason}</dd>
              </div>
            )}
          </dl>
        )}

        {editable && (
          <>
            {!round.eligible.ok ? (
              <p className="text-muted">{round.eligible.reason}.</p>
            ) : (
              <LeadProposalForm
                projectId={projectId}
                initial={
                  mine
                    ? {
                        plan: mine.plan,
                        budget: penceToPoundsInput(mine.budgetGBP),
                        timelineWeeks: String(mine.timelineWeeks),
                        coInvestorSharePercent: String(
                          mine.coInvestorShareBasisPoints / 100,
                        ),
                        proofFileId: mine.proofFileId,
                      }
                    : null
                }
              />
            )}
            {mine?.status === "SUBMITTED" && (
              <ActionButton
                action={leadAnswerAction}
                hidden={{ intent: "withdraw", projectId }}
                label="Withdraw my proposal"
                tone="secondary"
              />
            )}
            <p className="text-xs text-muted">
              Nobody (other investors, the agent or the landlord) sees your proposal
              before proposals close. The property price is fixed.
            </p>
          </>
        )}

        {round.own && (
          <div data-testid="lead-own-result">
            <p>
              Your score:{" "}
              <span className="font-semibold text-primary tabular-nums">
                {round.own.total} out of 100
              </span>
              , ranked {round.own.rank} of {round.own.entries}.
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
                {round.own.breakdown.map((part) => (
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
            {!round.own.won &&
              (round.own.appealed ? (
                <p className="mt-3 text-muted">
                  You appealed this result; PropLink will reply.
                </p>
              ) : (
                <div className="mt-3">
                  <ActionButton
                    action={leadAppealAction}
                    hidden={{ projectId }}
                    label="Appeal this result"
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
              ))}
          </div>
        )}

        <p>
          <Link href="/how-scoring-works" className="font-semibold text-accent underline">
            How scoring works
          </Link>
        </p>
      </div>
    </Panel>
  );
}
