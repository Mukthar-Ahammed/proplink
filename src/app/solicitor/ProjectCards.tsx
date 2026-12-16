import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { statusLabel } from "@/services/projects/common";
import { formatPounds } from "@/services/projects/shares";
import type { SolicitorDashboardRow } from "@/services/projects/solicitorDashboard";

const KYC: Record<string, string> = {
  NOT_STARTED: "KYC not started",
  PENDING: "KYC pending",
  APPROVED: "KYC approved",
  REJECTED: "KYC rejected",
};

const STAGE: Record<string, string> = {
  NOT_SOLD: "Not sold yet",
  SALE_RECORDED: "Sale recorded: confirm it",
  SALE_CONFIRMED: "Sale confirmed: settle it",
  SETTLED: "Settled",
};

const KIND: Record<string, string> = {
  PROJECT: "Project agreement",
  LANDLORD_AGENT: "Landlord and Agent",
  LANDLORD_INVESTOR: "Landlord and investors",
  AGENT_INVESTOR: "Agent and investors",
  INVESTOR_CO_INVESTOR: "Lead and Co-Investors",
};

/**
 * One card per project the Solicitor acts on (Brief §5; V3-4 task 10): what
 * needs them now, at a glance. Each card opens the project workspace.
 */
export function ProjectCards({ rows }: { rows: SolicitorDashboardRow[] }) {
  return (
    <ul className="space-y-4" data-testid="solicitor-projects">
      {rows.map((row) => {
        const kycOpen = row.parties.filter((party) => party.kycStatus !== "APPROVED");
        return (
          <li
            key={row.id}
            className="rounded-2xl border border-line bg-white p-4"
            data-testid="solicitor-project-card"
          >
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={`/solicitor/projects/${row.id}`}
                className="font-semibold text-primary hover:text-accent"
              >
                {row.title}
              </Link>
              <Badge>{statusLabel(row.status)}</Badge>
              {row.unreadMessages > 0 && (
                <Link
                  href="/messages"
                  className="text-sm font-medium text-accent"
                  data-testid="solicitor-unread"
                >
                  {row.unreadMessages} unread message{row.unreadMessages === 1 ? "" : "s"}
                </Link>
              )}
            </div>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs font-medium text-muted uppercase">Parties</dt>
                <dd className="text-body" data-testid="solicitor-card-kyc">
                  {row.parties.length} ·{" "}
                  {kycOpen.length === 0
                    ? "all KYC approved"
                    : `${kycOpen.length} without approved KYC`}
                </dd>
                {kycOpen.length > 0 && (
                  <ul className="mt-1 text-xs text-muted">
                    {kycOpen.map((party) => (
                      <li key={`${party.role}-${party.name}`}>
                        {party.name} ({party.role}):{" "}
                        {KYC[party.kycStatus] ?? party.kycStatus}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <dt className="text-xs font-medium text-muted uppercase">
                  Awaiting signature
                </dt>
                <dd className="text-body" data-testid="solicitor-card-signatures">
                  {row.awaitingSignature.length === 0
                    ? "Nothing out for signature"
                    : row.awaitingSignature.map((agreement) => (
                        <span key={agreement.id} className="block">
                          {KIND[agreement.kind]}: {agreement.signed} of {agreement.total}{" "}
                          signed
                        </span>
                      ))}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted uppercase">
                  Client account
                </dt>
                <dd className="text-body" data-testid="solicitor-card-account">
                  {row.clientAccount
                    ? `${formatPounds(row.clientAccount.heldGBP)} held`
                    : "—"}
                  {row.clientAccount && row.clientAccount.awaitingCheck > 0 && (
                    <span className="block text-xs text-danger">
                      {row.clientAccount.awaitingCheck} received before the
                      source-of-funds check passed
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted uppercase">Settlement</dt>
                <dd className="text-body" data-testid="solicitor-card-settlement">
                  {STAGE[row.settlement]}
                  {row.correctionsAwaitingAdmin > 0 && (
                    <span className="block text-xs text-muted">
                      {row.correctionsAwaitingAdmin} ledger correction
                      {row.correctionsAwaitingAdmin === 1 ? "" : "s"} awaiting PropLink
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
