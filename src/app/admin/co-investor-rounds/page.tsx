import Link from "next/link";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ActionButton } from "@/components/projects/ActionButton";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import { hasAdminPermission } from "@/services/admin/permissions";
import {
  coInvestorRoundsForAdmin,
  pendingCoInvestorProofs,
} from "@/services/projects/coInvestorCompetition";
import { formatPounds } from "@/services/projects/shares";

import { excludeCoInvestorOfferAction } from "../projects/co-investor-round/actions";

import { decideCoInvestorProofAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Co-Investor rounds | PropLink" };

const box =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

const ROUND: Record<string, string> = {
  OPEN: "Taking sealed offers",
  DECIDED: "Decided",
  FAILED: "Ended",
};

const OFFER: Record<string, string> = {
  SUBMITTED: "In the round",
  WITHDRAWN: "Withdrawn",
  ACCEPTED: "Accepted",
  NOT_CHOSEN: "Not accepted",
  EXCLUDED: "Removed",
};

const PROOF: Record<string, string> = {
  NONE: "no proof",
  PENDING: "proof to check",
  APPROVED: "proof checked",
  REJECTED: "proof not accepted",
};

/**
 * Brief v3.0 §4 step 9, §7 (ADR-103): optional Co-Investor proof-of-funds
 * checks, and every recent round with its offers. Removing an obvious
 * problem needs project oversight as well.
 */
export default async function AdminCoInvestorRoundsPage() {
  const session = await requireAdminPagePermission("VERIFICATION");
  const [proofs, rounds, oversight] = await Promise.all([
    pendingCoInvestorProofs(),
    coInvestorRoundsForAdmin(),
    hasAdminPermission(session.user.authUserId, "PROJECT_OVERSIGHT"),
  ]);

  return (
    <div className="space-y-8">
      <AdminPageHeader
        title="Co-Investor rounds"
        description="Check optional proof of funds, follow sealed offers and the top-down fill, and remove an obvious problem with a reason."
      />

      <Card>
        <CardBody>
          <CardTitle>Proof of funds to check ({proofs.length})</CardTitle>
          <p className="mt-1 text-sm text-muted">
            Optional for Co-Investors. Checked proof scores better; rounds do not wait for
            it.
          </p>
          {proofs.length === 0 ? (
            <p className="mt-4 text-sm text-muted">Nothing waiting.</p>
          ) : (
            <ul className="mt-4 divide-y divide-line" data-testid="co-investor-proofs">
              {proofs.map((p) => (
                <li key={p.id} className="space-y-3 py-4 text-sm">
                  <p>
                    <span className="font-semibold text-primary">{p.project.title}</span>
                    <span className="text-muted">
                      {" "}
                      · {p.investor.name ?? "Investor"} · offer{" "}
                      {formatPounds(p.amountGBP)}
                    </span>
                  </p>
                  <p>
                    <a
                      href={`/admin/co-investor-rounds/proof/${p.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-accent underline"
                    >
                      Open the proof of funds
                    </a>{" "}
                    <span className="text-xs text-muted">(each view is logged)</span>
                  </p>
                  <div className="flex flex-wrap items-start gap-4">
                    <ActionButton
                      action={decideCoInvestorProofAction}
                      hidden={{ offerId: p.id, decision: "approve" }}
                      label="Accept"
                    />
                    <ActionButton
                      action={decideCoInvestorProofAction}
                      hidden={{ offerId: p.id, decision: "reject" }}
                      label="Don't accept"
                      tone="danger"
                    >
                      <input
                        name="reason"
                        required
                        minLength={3}
                        maxLength={500}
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
          <CardTitle>Rounds ({rounds.length})</CardTitle>
          {rounds.length === 0 ? (
            <p className="mt-4 text-sm text-muted">No Co-Investor rounds yet.</p>
          ) : (
            <ul className="mt-4 divide-y divide-line" data-testid="co-investor-rounds">
              {rounds.map((round) => (
                <li key={round.id} className="space-y-3 py-4 text-sm">
                  <p>
                    <Link
                      href={`/admin/projects/${round.projectId}`}
                      className="font-semibold text-primary hover:text-accent"
                    >
                      {round.project.title}
                    </Link>
                    <span className="text-muted">
                      {" "}
                      · {ROUND[round.status]}
                      {round.status === "OPEN"
                        ? ` · closes ${formatLondon(round.closesAt)}`
                        : ""}
                      {round.targetGBP !== null
                        ? ` · filled ${formatPounds(round.filledGBP ?? BigInt(0))} of ${formatPounds(round.targetGBP)}`
                        : ""}
                      {round.endedReason ? ` · ${round.endedReason}` : ""}
                    </span>
                  </p>
                  {round.offers.length === 0 ? (
                    <p className="text-muted">No offers.</p>
                  ) : (
                    <ul className="space-y-2">
                      {round.offers.map((offer) => (
                        <li key={offer.id} className="rounded-lg border border-line p-3">
                          <p>
                            {offer.investor.name ?? "Investor"} ·{" "}
                            {formatPounds(offer.amountGBP)} · asks{" "}
                            {(offer.shareBasisPoints / 100).toFixed(2)}% ·{" "}
                            {PROOF[offer.proofStatus]} · {OFFER[offer.status]}
                            {offer.acceptedGBP !== null &&
                            offer.acceptedGBP < offer.amountGBP
                              ? ` (${formatPounds(offer.acceptedGBP)} part-filled)`
                              : ""}
                          </p>
                          {offer.statusReason && (
                            <p className="text-xs text-muted">{offer.statusReason}</p>
                          )}
                          {oversight &&
                            (offer.status === "SUBMITTED" ||
                              offer.status === "ACCEPTED") && (
                              <div className="mt-2">
                                <ActionButton
                                  action={excludeCoInvestorOfferAction}
                                  hidden={{ offerId: offer.id }}
                                  label="Remove offer"
                                  tone="danger"
                                >
                                  <input
                                    name="reason"
                                    required
                                    minLength={10}
                                    maxLength={500}
                                    placeholder="Reason (recorded and shown to the investor)"
                                    className={box}
                                  />
                                </ActionButton>
                              </div>
                            )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
