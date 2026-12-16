import { requireAdminPagePermission } from "@/lib/authz";
import {
  getPlatformSettings,
  listPlatformSettingsVersions,
} from "@/services/scoring/platformSettings";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";

import { SettingsForm } from "./SettingsForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Platform settings | PropLink" };

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/London",
});

/** Scoring weights, windows, thresholds and limits (Brief v3.0 §7, §12; ADR-091). */
export default async function AdminPlatformSettingsPage() {
  await requireAdminPagePermission("SYSTEM_INTEGRATIONS");
  const [current, history] = await Promise.all([
    getPlatformSettings(),
    listPlatformSettingsVersions(),
  ]);
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Platform settings"
        description="Scoring weights, competition windows, the valuation-gap threshold, call limits and badge thresholds. The weights are published on the How scoring works page."
      />
      <Card>
        <CardTitle>
          {current.version === 0 ? "Built-in defaults" : `Version ${current.version}`}
        </CardTitle>
        <CardBody>
          <p className="mb-6 text-sm text-muted">
            Saving adds a new version. A competition that is already open keeps the
            settings it started with.
          </p>
          <SettingsForm key={current.version} settings={current.settings} />
        </CardBody>
      </Card>
      <Card>
        <CardTitle>History</CardTitle>
        <CardBody>
          {history.length === 0 ? (
            <p className="text-sm text-muted">No changes yet.</p>
          ) : (
            <ul className="space-y-2 text-sm text-body">
              {history.map((row) => (
                <li key={row.version}>
                  <span className="font-medium text-primary">Version {row.version}</span>
                  {" · "}
                  {WHEN.format(row.createdAt)}
                  {row.note ? ` · ${row.note}` : ""}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
