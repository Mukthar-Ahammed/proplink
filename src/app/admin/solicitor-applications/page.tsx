import Link from "next/link";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { SolicitorApplicationStatus } from "@/generated/prisma/enums";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import {
  listApplications,
  listPendingFeeSchedules,
} from "@/services/solicitorMembership/membership";

import { unreadSupportCounts } from "@/services/solicitorMembership/supportChat";

import { DecideFeeScheduleForm } from "./AdminForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Solicitor applications | PropLink" };

const pounds = (pence: bigint) => `£${(Number(pence) / 100).toLocaleString("en-GB")}`;
const LABEL: Record<SolicitorApplicationStatus, string> = {
  DRAFT: "Not sent",
  SUBMITTED: "Waiting for review",
  CHANGES_REQUESTED: "Changes requested",
  APPROVED: "Approved",
  REJECTED: "Refused",
};

/**
 * Brief v3.0 §6 (ADR-095): Solicitors apply in the app with firm documents
 * and a fixed fee schedule; an Admin approves, asks for changes or refuses.
 * Later fee-schedule versions from approved Solicitors are checked here too.
 */
export default async function AdminSolicitorApplicationsPage() {
  await requireAdminPagePermission("SOLICITOR_MANAGEMENT");
  const [all, fees, unread] = await Promise.all([
    listApplications({}),
    listPendingFeeSchedules(),
    unreadSupportCounts(),
  ]);
  const waiting = all.filter((a) => a.status === SolicitorApplicationStatus.SUBMITTED);
  const others = all.filter((a) => a.status !== SolicitorApplicationStatus.SUBMITTED);
  const row = (a: (typeof all)[number]) => (
    <li
      key={a.id}
      className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
    >
      <span>
        <Link
          href={`/admin/solicitor-applications/${a.id}`}
          className="font-semibold text-primary hover:text-accent"
        >
          {a.firmName ?? "Firm not named"}
        </Link>
        <span className="text-muted">
          {" "}
          · {a.profile.name ?? "Applicant"} · SRA {a.sraFirmNumber ?? "—"}
        </span>
        {(unread.get(a.id) ?? 0) > 0 && (
          <span
            className="ml-2 rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-white"
            data-testid="support-unread"
          >
            {unread.get(a.id)} new message{unread.get(a.id) === 1 ? "" : "s"}
          </span>
        )}
      </span>
      <span className="text-muted">
        {LABEL[a.status]}
        {a.submittedAt && ` · sent ${formatLondon(a.submittedAt)}`}
      </span>
    </li>
  );
  return (
    <>
      <AdminPageHeader
        title="Solicitor applications"
        description="Solicitors apply with firm documents and a fixed fee schedule. Check the SRA register and the insurance, then approve, ask for changes or refuse."
      />
      <Card>
        <CardBody>
          <CardTitle>Waiting for review ({waiting.length})</CardTitle>
          {waiting.length === 0 ? (
            <p className="text-sm text-muted">None.</p>
          ) : (
            <ul className="divide-y divide-line" data-testid="applications-waiting">
              {waiting.map(row)}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card className="mt-6">
        <CardBody>
          <CardTitle>Fee schedule changes ({fees.length})</CardTitle>
          {fees.length === 0 && <p className="text-sm text-muted">None.</p>}
          <div className="space-y-6">
            {fees.map((s) => (
              <div key={s.id} className="space-y-2 text-sm">
                <p className="font-semibold text-primary">
                  {s.owner.name ?? "Solicitor"} · version {s.version} · sent{" "}
                  {formatLondon(s.submittedAt)}
                </p>
                <ul className="space-y-1">
                  {s.items.map((i) => (
                    <li key={i.position} className="flex justify-between gap-4">
                      <span>
                        {i.label}
                        {i.kind === "DISBURSEMENT" && (
                          <span className="text-muted"> (disbursement)</span>
                        )}
                      </span>
                      <span>{pounds(i.amountGBP)}</span>
                    </li>
                  ))}
                </ul>
                {s.note && <p className="text-muted">Note: {s.note}</p>}
                <DecideFeeScheduleForm scheduleId={s.id} />
              </div>
            ))}
          </div>
        </CardBody>
      </Card>
      <Card className="mt-6">
        <CardBody>
          <CardTitle>Other applications</CardTitle>
          {others.length === 0 ? (
            <p className="text-sm text-muted">None.</p>
          ) : (
            <ul className="divide-y divide-line">{others.map(row)}</ul>
          )}
        </CardBody>
      </Card>
    </>
  );
}
