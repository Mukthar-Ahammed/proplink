import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import { hasAdminPermission } from "@/services/admin/permissions";
import { getSiteVisitSettings, listDisputedVisits } from "@/services/landlord/siteVisits";

import { ResolveVisitForm, VisitSettingsForm } from "./Forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Site visits | PropLink" };

/**
 * Disputed site visits and the visit rules (ADR-084, OD-39). Deciding needs
 * case management; the rules need listing moderation.
 */
export default async function AdminSiteVisitsPage() {
  const session = await requireAdminPagePermission("CASE_MANAGEMENT");
  const actor = { profileId: session.user.authUserId, legacyUserId: session.user.id };
  const [disputes, settings, canEditRules] = await Promise.all([
    listDisputedVisits(actor),
    getSiteVisitSettings(),
    hasAdminPermission(actor.profileId, "LISTING_MODERATION"),
  ]);
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Site visits"
        description="Landlords dispute visits an agent marked as done. Decide each one: if it did not take place, the agent's proposal is withdrawn."
      />
      <Card>
        <CardTitle>Disputed visits</CardTitle>
        <CardBody>
          {!disputes || disputes.length === 0 ? (
            <p className="text-sm text-muted">No disputes waiting.</p>
          ) : (
            <ul className="divide-y divide-line">
              {disputes.map((visit) => (
                <li key={visit.id} className="space-y-3 py-4" data-testid="dispute-row">
                  <p className="font-semibold text-primary">
                    {visit.listing.title}
                    {visit.listing.city ? ` · ${visit.listing.city}` : ""}
                  </p>
                  <p className="text-sm text-muted">
                    Agent: {visit.agent.name ?? visit.agent.id} · booked{" "}
                    {visit.confirmedSlot ? formatLondon(visit.confirmedSlot) : "—"} ·
                    marked done{" "}
                    {visit.completedAt ? formatLondon(visit.completedAt) : "—"} · disputed{" "}
                    {visit.disputedAt ? formatLondon(visit.disputedAt) : "—"}
                  </p>
                  <p className="rounded-2xl border border-line bg-surface p-3 text-sm text-body">
                    Landlord: {visit.disputeReason}
                  </p>
                  <ResolveVisitForm visitId={visit.id} />
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Visit rules</CardTitle>
        <CardBody>
          {canEditRules ? (
            <VisitSettingsForm values={settings} />
          ) : (
            <p className="text-sm text-muted">
              Up to {settings.maxOpenPerListing} agents per property and{" "}
              {settings.maxOpenPerAgent} open requests per agent; at least{" "}
              {settings.minNoticeHours} hours&apos; notice, up to {settings.maxDaysAhead}{" "}
              days ahead; landlords may dispute within {settings.disputeWindowHours}{" "}
              hours. Changing them needs the listing moderation permission.
            </p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
