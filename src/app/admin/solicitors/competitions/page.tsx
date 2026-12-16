import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ActionButton } from "@/components/projects/ActionButton";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import { hasAdminPermission } from "@/services/admin/permissions";
import { formatPounds } from "@/services/projects/shares";
import { liveSolicitorRoundsForAdmin } from "@/services/projects/solicitorCompetition";

import { overrideSolicitorAction } from "../../projects/solicitor-competition/actions";

import { solicitorRoundAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Solicitor competitions | PropLink" };

const box =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

const BID: Record<string, string> = {
  SUBMITTED: "Standing",
  WITHDRAWN: "Withdrawn",
  EXCLUDED: "Excluded",
  APPOINTED: "Appointed",
  NOT_CHOSEN: "Not chosen",
};

/**
 * Brief v3.0 §4 step 8, §7 (ADR-099): live Solicitor rounds with each bid's
 * fee and score. Once ranked, appoint the winner, exclude them (the next one
 * wins) or, with project oversight, pick another bid with a reason.
 */
export default async function AdminSolicitorCompetitionsPage() {
  const session = await requireAdminPagePermission("SOLICITOR_MANAGEMENT");
  const [rounds, oversight] = await Promise.all([
    liveSolicitorRoundsForAdmin(),
    hasAdminPermission(session.user.authUserId, "PROJECT_OVERSIGHT"),
  ]);

  return (
    <div className="space-y-8">
      <AdminPageHeader
        title="Solicitor competitions"
        description="Follow live Solicitor rounds and appoint the Solicitor ranked first."
      />
      {rounds.length === 0 && (
        <p className="text-sm text-muted" data-testid="admin-solicitor-rounds-empty">
          No live rounds. A round opens when a project&apos;s Lead Investor is confirmed.
        </p>
      )}
      {rounds.map((round) => {
        const winner = round.bids.find((bid) => bid.id === round.winnerBidId);
        const standing = round.bids.filter(
          (bid) => bid.status === "SUBMITTED" && bid.id !== round.winnerBidId,
        );
        return (
          <Card key={round.id}>
            <CardBody>
              <CardTitle>{round.title}</CardTitle>
              <p className="mt-1 text-sm text-muted">
                {round.status === "OPEN"
                  ? `Taking sealed bids until ${formatLondon(round.closesAt)}`
                  : `Ranked ${round.decidedAt ? formatLondon(round.decidedAt) : ""}; waiting to appoint`}
              </p>
              <table
                className="mt-4 w-full text-left text-sm"
                data-testid="admin-solicitor-bids"
              >
                <thead className="text-xs uppercase text-muted">
                  <tr>
                    <th className="py-1">Firm</th>
                    <th>Fee + disbursements</th>
                    <th>Score</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {round.bids.map((bid) => (
                    <tr key={bid.id}>
                      <td className="py-2">
                        {bid.firm.name}
                        <span className="text-muted">
                          {" "}
                          · {bid.solicitor.name ?? "Solicitor"}
                        </span>
                        {bid.conflictRaisedBy && (
                          <p className="text-xs text-danger">
                            Conflict raised: {bid.conflictNote}
                          </p>
                        )}
                      </td>
                      <td>
                        {formatPounds(bid.feeGBP)} + {formatPounds(bid.disbursementsGBP)}
                      </td>
                      <td>
                        {bid.score
                          ? `#${bid.score.rank} · ${bid.score.total.toFixed(1)}`
                          : "—"}
                      </td>
                      <td>
                        {bid.id === round.winnerBidId ? "Ranked first" : BID[bid.status]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {round.status === "DECIDED" && winner && (
                <div className="mt-5 flex flex-wrap items-start gap-6">
                  <ActionButton
                    action={solicitorRoundAction}
                    hidden={{ projectId: round.projectId, intent: "appoint" }}
                    label={`Instruct ${winner.firm.name}`}
                  >
                    {winner.conflictRaisedBy && (
                      <label className="block text-sm text-body">
                        Reason to appoint despite the conflict
                        <input
                          name="reason"
                          required
                          minLength={10}
                          maxLength={500}
                          className={box}
                        />
                      </label>
                    )}
                  </ActionButton>
                  <ActionButton
                    action={solicitorRoundAction}
                    hidden={{ projectId: round.projectId, intent: "exclude" }}
                    label="Exclude"
                    tone="danger"
                  >
                    <input
                      name="reason"
                      required
                      minLength={3}
                      maxLength={500}
                      placeholder="Reason (for example, conflict confirmed)"
                      aria-label="Reason for excluding"
                      className={box}
                    />
                  </ActionButton>
                  {oversight && standing.length > 0 && (
                    <ActionButton
                      action={overrideSolicitorAction}
                      hidden={{ projectId: round.projectId }}
                      label="Change winner"
                      tone="secondary"
                    >
                      <select
                        name="bidId"
                        required
                        aria-label="New winner"
                        className={box}
                      >
                        {standing.map((bid) => (
                          <option key={bid.id} value={bid.id}>
                            {bid.firm.name}
                          </option>
                        ))}
                      </select>
                      <input
                        name="reason"
                        required
                        minLength={10}
                        maxLength={1000}
                        placeholder="Reason (recorded and shown in the audit)"
                        aria-label="Reason for changing the winner"
                        className={box}
                      />
                    </ActionButton>
                  )}
                </div>
              )}
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}
