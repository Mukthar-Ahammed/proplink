import Link from "next/link";

import {
  ArrowIcon,
  ArrowLink,
  ClockIcon,
  IconChip,
  InvestorEmpty,
  InvestorSectionTitle,
  StatusPill,
} from "@/components/investor/InvestorUi";
import { Role } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import { listAgentVisits } from "@/services/landlord/siteVisits";

export const dynamic = "force-dynamic";
export const metadata = { title: "Agent — Site visits", robots: { index: false } };

const STATUS: Record<string, string> = {
  REQUESTED: "Waiting for the landlord",
  CONFIRMED: "Confirmed",
  DECLINED: "Declined",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
  COMPLETED: "Visited",
  DISPUTED: "Disputed",
  NO_SHOW: "Did not take place",
};
const TONE: Record<string, "accent" | "success" | "warning" | "neutral"> = {
  REQUESTED: "accent",
  CONFIRMED: "success",
  COMPLETED: "success",
  DISPUTED: "warning",
  NO_SHOW: "warning",
};

/** The Agent's own site visits across landlord listings (ADR-084). */
export default async function AgentVisitsPage() {
  const session = await requirePageRole(Role.AGENT);
  const visits = await listAgentVisits({
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  });
  return (
    <section className="space-y-5">
      <InvestorSectionTitle
        title="Site"
        tail="visits"
        description="Visit a landlord's property before you send a proposal. Times are UK time."
      />
      {visits.length === 0 ? (
        <InvestorEmpty
          title="No visits yet"
          action={
            <ArrowLink href="/agent/marketplace">Browse landlord listings</ArrowLink>
          }
        >
          Open a landlord listing and request a visit from its Site visit tab.
        </InvestorEmpty>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-white shadow-sm">
          {visits.map((visit) => (
            <li
              key={visit.id}
              className="group relative flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 transition-colors hover:bg-surface/60 sm:px-6"
            >
              <div className="flex min-w-0 items-center gap-3">
                <IconChip tone={visit.status === "CONFIRMED" ? "success" : "accent"}>
                  <ClockIcon />
                </IconChip>
                <div className="min-w-0">
                  <Link
                    href={`/agent/marketplace/${visit.listing.id}?tab=visit`}
                    className="font-semibold text-primary after:absolute after:inset-0 focus:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset"
                  >
                    {visit.listing.title}
                  </Link>
                  <p className="mt-0.5 text-sm text-muted">
                    {visit.listing.city ? `${visit.listing.city} · ` : ""}
                    {visit.confirmedSlot
                      ? formatLondon(visit.confirmedSlot)
                      : `${visit.proposedSlots.length} time${visit.proposedSlots.length === 1 ? "" : "s"} suggested`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <StatusPill tone={TONE[visit.status] ?? "neutral"}>
                  {STATUS[visit.status] ?? visit.status}
                </StatusPill>
                <ArrowIcon className="h-4 w-4 text-accent transition-transform group-hover:translate-x-0.5" />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
