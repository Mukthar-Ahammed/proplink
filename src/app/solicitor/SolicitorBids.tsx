import { PortalSection } from "@/components/portal/PortalShell";
import { ActionButton } from "@/components/projects/ActionButton";
import { Badge } from "@/components/ui/badge";
import { formatLondon } from "@/lib/londonTime";
import { formatPounds } from "@/services/projects/shares";
import type { solicitorInvitations } from "@/services/projects/solicitorCompetition";

import { solicitorBidAction } from "./bidActions";

type Invitations = Awaited<ReturnType<typeof solicitorInvitations>>;

const STATUS: Record<string, string> = {
  SUBMITTED: "In the running",
  WITHDRAWN: "Withdrawn",
  EXCLUDED: "Not in the running",
  APPOINTED: "Appointed",
  NOT_CHOSEN: "Not chosen",
};

const input = "rounded-lg border border-line px-2 py-1 text-sm";

/**
 * ADR-099 dashboard sections: projects the Solicitor is invited to bid for
 * (a fixed fee and disbursements, sealed until close) and their own bids
 * with their rank once scored. Other bids are never shown.
 */
export function SolicitorBids({ open, mine }: Invitations) {
  const bidOn = new Map(
    mine
      .filter((bid) => bid.competition.status === "OPEN")
      .map((bid) => [bid.projectId, bid]),
  );
  return (
    <>
      {open.length > 0 && (
        <PortalSection title="Invitations to bid">
          <ul className="space-y-4" data-testid="solicitor-invitations">
            {open.map((row) => {
              const bid = bidOn.get(row.projectId);
              const standing = bid?.status === "SUBMITTED" ? bid : null;
              return (
                <li
                  key={row.projectId}
                  className="rounded-2xl border border-line bg-white p-4"
                >
                  <p className="font-semibold text-primary">{row.title}</p>
                  <p className="mb-3 text-sm text-muted">
                    {row.city ? `${row.city} · ` : ""}closes {formatLondon(row.closesAt)}{" "}
                    · {row.bids} {row.bids === 1 ? "bid" : "bids"} so far. Fee and reviews
                    decide; an exact tie goes to the Solicitor appointed least recently.
                  </p>
                  {bid && !standing ? (
                    <p className="text-sm text-muted">You withdrew from this round.</p>
                  ) : (
                    <div className="flex flex-wrap items-start gap-6">
                      <ActionButton
                        action={solicitorBidAction}
                        hidden={{ projectId: row.projectId, intent: "bid" }}
                        label={standing ? "Update bid" : "Send bid"}
                      >
                        <div className="flex flex-wrap gap-2">
                          <input
                            name="fee"
                            required
                            inputMode="decimal"
                            maxLength={12}
                            defaultValue={
                              standing ? String(Number(standing.feeGBP) / 100) : ""
                            }
                            placeholder="Fixed fee £"
                            aria-label="Fixed fee in pounds"
                            className={`w-36 ${input}`}
                          />
                          <input
                            name="disbursements"
                            inputMode="decimal"
                            maxLength={12}
                            defaultValue={
                              standing
                                ? String(Number(standing.disbursementsGBP) / 100)
                                : ""
                            }
                            placeholder="Disbursements £"
                            aria-label="Disbursements in pounds"
                            className={`w-36 ${input}`}
                          />
                          <input
                            name="disbursementsNote"
                            maxLength={1000}
                            defaultValue={standing?.disbursementsNote ?? ""}
                            placeholder="What the disbursements cover"
                            aria-label="What the disbursements cover"
                            className={`w-72 ${input}`}
                          />
                        </div>
                        <label className="flex max-w-xl items-start gap-2 text-sm text-body">
                          <input
                            type="checkbox"
                            name="noConflict"
                            required
                            className="mt-1"
                          />
                          <span>
                            I have checked for conflicts: neither I nor my firm has a
                            conflict of interest with any party to this project.
                          </span>
                        </label>
                        <p className="text-xs text-muted">
                          VAT included. The figures you confirm become the fee in the
                          project agreement if you are appointed.
                        </p>
                      </ActionButton>
                      {standing && (
                        <ActionButton
                          action={solicitorBidAction}
                          hidden={{ projectId: row.projectId, intent: "withdraw" }}
                          label="Withdraw"
                          tone="danger"
                        />
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </PortalSection>
      )}
      {mine.length > 0 && (
        <PortalSection title="Your bids">
          <ul className="divide-y divide-line" data-testid="solicitor-bids">
            {mine.map((bid) => (
              <li key={bid.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                <span className="font-semibold text-primary">{bid.title}</span>
                <Badge>
                  {bid.chosen && bid.status === "SUBMITTED"
                    ? "Ranked first"
                    : STATUS[bid.status]}
                </Badge>
                <span className="text-muted">
                  {formatPounds(bid.feeGBP)} fee + {formatPounds(bid.disbursementsGBP)}{" "}
                  disbursements
                </span>
                {bid.own && (
                  <span className="text-muted" data-testid="solicitor-bid-rank">
                    ranked {bid.own.rank} of {bid.own.entries}
                  </span>
                )}
                {bid.status === "EXCLUDED" && bid.statusReason && (
                  <span className="text-muted">({bid.statusReason})</span>
                )}
              </li>
            ))}
          </ul>
        </PortalSection>
      )}
    </>
  );
}
