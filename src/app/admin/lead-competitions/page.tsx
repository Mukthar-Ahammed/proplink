import Link from "next/link";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ActionButton } from "@/components/projects/ActionButton";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  listPendingProofs,
  liveLeadRoundsForAdmin,
  openAppealsForAdmin,
} from "@/services/projects/leadCompetition";
import { formatPounds } from "@/services/projects/shares";

import {
  decideAppealAction,
  overrideLeadAction,
} from "../projects/lead-competition/actions";

import { decideProofAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Lead competitions | PropLink" };

const box =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

const PHASE: Record<string, string> = {
  OPEN: "Taking sealed proposals",
  CHECKING_FUNDS: "Closed; checking proof of funds",
  OFFERING: "Lead offered",
};

/**
 * Brief v3.0 §7-§8 (ADR-097): proof-of-funds checks for Lead proposals;
 * live rounds with their ranking and the winner override; open scoring
 * appeals. Override and appeals need project oversight as well.
 */
export default async function AdminLeadCompetitionsPage() {
  const session = await requireAdminPagePermission("VERIFICATION");
  const [proofs, rounds, oversight] = await Promise.all([
    listPendingProofs(),
    liveLeadRoundsForAdmin(),
    hasAdminPermission(session.user.authUserId, "PROJECT_OVERSIGHT"),
  ]);
  const appeals = oversight ? await openAppealsForAdmin() : [];

  return (
    <div className="space-y-8">
      <AdminPageHeader
        title="Lead competitions"
        description="Check proof of funds, follow live Lead rounds, change a winner with a reason and decide appeals."
      />

      <Card>
        <CardBody>
          <CardTitle>Proof of funds to check ({proofs.length})</CardTitle>
          <p className="mt-1 text-sm text-muted">
            A closed round is ranked only once every proof in it is checked.
          </p>
          {proofs.length === 0 ? (
            <p className="mt-4 text-sm text-muted">Nothing waiting.</p>
          ) : (
            <ul className="mt-4 divide-y divide-line" data-testid="pending-proofs">
              {proofs.map((p) => (
                <li key={p.id} className="space-y-3 py-4 text-sm">
                  <p>
                    <span className="font-semibold text-primary">{p.project.title}</span>
                    <span className="text-muted">
                      {" "}
                      · {p.investor.name ?? "Investor"} · budget{" "}
                      {formatPounds(p.budgetGBP)} · capital needed{" "}
                      {formatPounds(p.project.capitalRequiredGBP)} · proposals close{" "}
                      {formatLondon(p.competition.closesAt)}
                    </span>
                  </p>
                  <p>
                    <a
                      href={`/admin/lead-competitions/proof/${p.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-accent underline"
                    >
                      Open {p.proofFile.originalName}
                    </a>{" "}
                    <span className="text-xs text-muted">(each view is logged)</span>
                  </p>
                  <div className="flex flex-wrap items-start gap-4">
                    <ActionButton
                      action={decideProofAction}
                      hidden={{ proposalId: p.id, decision: "approve" }}
                      label="Accept"
                    />
                    <ActionButton
                      action={decideProofAction}
                      hidden={{ proposalId: p.id, decision: "reject" }}
                      label="Don't accept"
                      tone="danger"
                    >
                      <input
                        name="reason"
                        required
                        minLength={3}
                        maxLength={1000}
                        placeholder="Reason (the investor sees it)"
                        className={box}
                      />
                    </ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardBody>
          <CardTitle>Live rounds ({rounds.length})</CardTitle>
          {rounds.length === 0 ? (
            <p className="mt-4 text-sm text-muted">No live rounds.</p>
          ) : (
            <ul className="mt-4 divide-y divide-line" data-testid="live-lead-rounds">
              {rounds.map((round) => {
                const standing = round.proposals.filter(
                  (p) => p.status === "SUBMITTED" && p.proofStatus === "APPROVED",
                );
                return (
                  <li key={round.id} className="space-y-3 py-4 text-sm">
                    <p>
                      <Link
                        href={`/admin/projects/${round.projectId}`}
                        className="font-semibold text-primary hover:text-accent"
                      >
                        {round.title}
                      </Link>
                      <span className="text-muted">
                        {" "}
                        · {PHASE[round.status] ?? round.status} · closes{" "}
                        {formatLondon(round.closesAt)}
                        {round.offerExpiresAt
                          ? ` · offer ends ${formatLondon(round.offerExpiresAt)}`
                          : ""}
                      </span>
                    </p>
                    {round.status !== "OPEN" && (
                      <ol className="space-y-1">
                        {round.proposals.map((p) => (
                          <li key={p.id}>
                            {p.investor.name ?? "Investor"}:{" "}
                            {p.score
                              ? `${p.score.total} / 100, rank ${p.score.rank}`
                              : "not scored"}{" "}
                            · {p.status.toLowerCase()} · proof{" "}
                            {p.proofStatus.toLowerCase()} ·{" "}
                            {p.coInvestorShareBasisPoints / 100}% to co-investors ·{" "}
                            {p.timelineWeeks} weeks
                          </li>
                        ))}
                      </ol>
                    )}
                    {round.status === "OPEN" && (
                      <p className="text-muted">
                        {round.proposals.length} sealed proposal
                        {round.proposals.length === 1 ? "" : "s"}.
                      </p>
                    )}
                    {oversight && round.status === "OFFERING" && standing.length > 0 && (
                      <ActionButton
                        action={overrideLeadAction}
                        hidden={{ projectId: round.projectId }}
                        label="Offer the lead to this proposal instead"
                        tone="secondary"
                      >
                        <label className="block text-sm font-medium text-primary">
                          Proposal
                          <select name="proposalId" required className={box}>
                            {standing.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.investor.name ?? "Investor"}
                                {p.score ? ` (rank ${p.score.rank})` : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block text-sm font-medium text-primary">
                          Reason (recorded with the result)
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

      {oversight && (
        <Card>
          <CardBody>
            <CardTitle>Open appeals ({appeals.length})</CardTitle>
            <p className="mt-1 text-sm text-muted">
              Upholding records the decision; change the winner above if it should change.
            </p>
            {appeals.length === 0 ? (
              <p className="mt-4 text-sm text-muted">No open appeals.</p>
            ) : (
              <ul className="mt-4 divide-y divide-line" data-testid="open-appeals">
                {appeals.map((appeal) => (
                  <li key={appeal.id} className="space-y-3 py-4 text-sm">
                    <p className="font-semibold text-primary">
                      {appeal.about}
                      <span className="font-normal text-muted">
                        {" "}
                        · {formatLondon(appeal.createdAt)}
                      </span>
                    </p>
                    <p className="whitespace-pre-line">{appeal.reason}</p>
                    <div className="flex flex-wrap items-start gap-4">
                      {(["uphold", "reject"] as const).map((decision) => (
                        <ActionButton
                          key={decision}
                          action={decideAppealAction}
                          hidden={{ appealId: appeal.id, decision }}
                          label={decision === "uphold" ? "Uphold" : "Reject"}
                          tone={decision === "uphold" ? "primary" : "secondary"}
                        >
                          <input
                            name="note"
                            required
                            minLength={10}
                            maxLength={2000}
                            placeholder="Note to the member"
                            className={box}
                          />
                        </ActionButton>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
