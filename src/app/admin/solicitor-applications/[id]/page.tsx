import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { SolicitorApplicationStatus } from "@/generated/prisma/enums";
import { requireAdminPagePermission } from "@/lib/authz";
import { formatLondon } from "@/lib/londonTime";
import {
  DOCUMENT_KIND_LABELS,
  getApplicationForAdmin,
} from "@/services/solicitorMembership/membership";
import { supportMessagesForAdmin } from "@/services/solicitorMembership/supportChat";
import { SupportThread } from "@/components/solicitors/SupportThread";

import { sendSupportReplyAction } from "../actions";
import { DecideApplicationForm, OpenDocument, UploadForApplicant } from "../AdminForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Solicitor application | PropLink" };

const pounds = (pence: bigint | null) =>
  pence == null ? "—" : `£${(Number(pence) / 100).toLocaleString("en-GB")}`;

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="text-primary">{value}</dd>
    </div>
  );
}

export default async function AdminSolicitorApplicationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdminPagePermission("SOLICITOR_MANAGEMENT");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const view = await getApplicationForAdmin(id);
  if (!view) notFound();
  const { application: a, schedules, existingFirm } = view;
  const support = await supportMessagesForAdmin(a.id);
  const schedule = schedules.pending ?? schedules.published;
  const open =
    a.status !== SolicitorApplicationStatus.APPROVED &&
    a.status !== SolicitorApplicationStatus.REJECTED;
  return (
    <>
      <AdminPageHeader
        title={a.firmName ?? "Solicitor application"}
        description={`${a.profile.name ?? "Applicant"} · ${a.profile.legacyUser?.email ?? "no email"}`}
      />
      <p className="mb-4 text-sm">
        <Link href="/admin/solicitor-applications" className="text-accent">
          ← All applications
        </Link>
      </p>
      <Card>
        <CardBody>
          <CardTitle>Firm and regulation</CardTitle>
          <dl>
            <Row label="Status" value={a.status.replace("_", " ").toLowerCase()} />
            <Row label="SRA firm number" value={a.sraFirmNumber ?? "—"} />
            <Row label="Solicitor's SRA number" value={a.sraSolicitorId ?? "—"} />
            <Row label="Office" value={a.officeAddress ?? "—"} />
            <Row label="Regions" value={a.regions.join(", ") || "—"} />
            <Row
              label="Experience"
              value={a.experienceYears != null ? `${a.experienceYears} years` : "—"}
            />
            <Row label="Work" value={a.workTypes.join(", ") || "—"} />
            <Row label="Insurer" value={a.insurerName ?? "—"} />
            <Row label="Cover" value={pounds(a.insuranceCoverGBP)} />
            <Row
              label="Insurance renews"
              value={
                a.insuranceRenewsOn ? a.insuranceRenewsOn.toISOString().slice(0, 10) : "—"
              }
            />
            <Row label="Sent" value={a.submittedAt ? formatLondon(a.submittedAt) : "—"} />
            <Row
              label="Panel firm"
              value={
                a.firm
                  ? `${a.firm.name} (${a.firm.status.toLowerCase()})`
                  : existingFirm
                    ? `Matches ${existingFirm.name} (${existingFirm.status.toLowerCase()}) on the panel`
                    : "New firm: approving adds it to the panel"
              }
            />
          </dl>
          <p className="mt-3 text-sm text-muted">
            Check the firm and the solicitor on the SRA register before approving.
          </p>
        </CardBody>
      </Card>
      <Card className="mt-6">
        <CardBody>
          <CardTitle>Documents</CardTitle>
          <ul className="divide-y divide-line">
            {a.documents.length === 0 && (
              <li className="py-2 text-sm text-muted">None.</li>
            )}
            {a.documents.map((d) => (
              <li
                key={d.id}
                className="flex items-center justify-between gap-3 py-2 text-sm"
              >
                <span>
                  <strong>{DOCUMENT_KIND_LABELS[d.kind]}</strong>
                  <span className="text-muted">
                    {" "}
                    · {d.file.originalName}
                    {d.byAdmin && " · added by an Admin"}
                    {d.file.status !== "AVAILABLE" && ` · ${d.file.status.toLowerCase()}`}
                  </span>
                </span>
                {d.file.status === "AVAILABLE" && <OpenDocument documentId={d.id} />}
              </li>
            ))}
          </ul>
          {open && (
            <div className="mt-4">
              <p className="mb-2 text-sm text-muted">
                If the applicant could only email a document, add it here and delete the
                email.
              </p>
              <UploadForApplicant
                applicationId={a.id}
                kinds={Object.entries(DOCUMENT_KIND_LABELS).map(([value, label]) => ({
                  value,
                  label,
                }))}
              />
            </div>
          )}
        </CardBody>
      </Card>
      <Card className="mt-6">
        <CardBody>
          <CardTitle>
            Fixed fee schedule{schedule ? ` · version ${schedule.version}` : ""}
          </CardTitle>
          {!schedule ? (
            <p className="text-sm text-muted">None yet.</p>
          ) : (
            <>
              <ul className="space-y-1 text-sm">
                {schedule.items.map((i) => (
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
              {schedule.note && (
                <p className="mt-2 text-sm text-muted">Note: {schedule.note}</p>
              )}
              <p className="mt-2 text-sm text-muted">
                Approving the application approves this fee schedule; check it is
                reasonable.
              </p>
            </>
          )}
        </CardBody>
      </Card>
      {a.status === SolicitorApplicationStatus.SUBMITTED && (
        <Card className="mt-6">
          <CardBody>
            <CardTitle>Decision</CardTitle>
            <DecideApplicationForm applicationId={a.id} />
          </CardBody>
        </Card>
      )}
      {a.decisionNote && (
        <p className="mt-6 text-sm text-muted">Last note: {a.decisionNote}</p>
      )}
      <Card className="mt-6">
        <CardBody>
          <CardTitle>Support chat with the applicant</CardTitle>
          <SupportThread
            viewer="admin"
            send={sendSupportReplyAction}
            hidden={{ applicationId: a.id }}
            emptyText="The applicant has not written."
            messages={support.map((m) => ({
              ...m,
              createdAt: m.createdAt.toISOString(),
            }))}
          />
        </CardBody>
      </Card>
    </>
  );
}
