import Link from "next/link";

import { formatLondon } from "@/lib/londonTime";
import type {
  myLeadProposals,
  openLeadProjects,
} from "@/services/projects/leadCompetition";

const STATUS: Record<string, string> = {
  SUBMITTED: "In the running",
  WITHDRAWN: "Withdrawn",
  EXCLUDED: "Not in the running",
  OFFERED: "Offered the lead: confirm now",
  CONFIRMED: "You are the Lead",
  DECLINED: "Declined",
  LAPSED: "Offer lapsed",
};
const PROOF: Record<string, string> = {
  PENDING: "proof being checked",
  APPROVED: "proof checked",
  REJECTED: "proof not accepted",
};

/**
 * ADR-097 dashboard lists: projects taking sealed Lead proposals (shown to
 * eligible Lead Investors only) and the Investor's own proposals with their
 * rank and proof-of-funds status.
 */
export function LeadLists({
  open,
  mine,
}: {
  open: Awaited<ReturnType<typeof openLeadProjects>>;
  mine: Awaited<ReturnType<typeof myLeadProposals>>;
}) {
  if (open.length === 0 && mine.length === 0) return null;
  const proposed = new Set(mine.map((p) => p.projectId));
  const fresh = open.filter((p) => !proposed.has(p.id));
  return (
    <div className="mb-6 grid gap-4 lg:grid-cols-2">
      {fresh.length > 0 && (
        <section
          className="rounded-2xl border border-warning/40 bg-warning/5 p-5"
          data-testid="open-for-lead"
        >
          <h3 className="text-base font-semibold text-primary">
            Open for Lead proposals
          </h3>
          <ul className="mt-3 divide-y divide-line text-sm">
            {fresh.map((p) => (
              <li key={p.id} className="py-2">
                <Link
                  href={`/investor/projects/${p.id}`}
                  className="font-semibold text-primary hover:text-accent"
                >
                  {p.title}
                </Link>
                <span className="text-muted">
                  {" "}
                  · {p.city} · closes {formatLondon(p.closesAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {mine.length > 0 && (
        <section
          className="rounded-2xl border border-line bg-white p-5"
          data-testid="my-lead-proposals"
        >
          <h3 className="text-base font-semibold text-primary">My Lead proposals</h3>
          <ul className="mt-3 divide-y divide-line text-sm">
            {mine.map((p) => (
              <li key={p.id} className="py-2">
                <Link
                  href={`/investor/projects/${p.projectId}`}
                  className="font-semibold text-primary hover:text-accent"
                >
                  {p.title}
                </Link>
                <span className="text-muted">
                  {" "}
                  · {STATUS[p.status] ?? p.status} · {PROOF[p.proofStatus]}
                  {p.rank !== null ? ` · ranked ${p.rank} of ${p.entries}` : ""}
                  {p.phase === "open" ? ` · closes ${formatLondon(p.closesAt)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
