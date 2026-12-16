import Link from "next/link";

import { PortalSection } from "@/components/portal/PortalShell";
import { SupportThread } from "@/components/solicitors/SupportThread";
import { Badge } from "@/components/ui/badge";
import { Role, SolicitorApplicationStatus } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import {
  DOCUMENT_KIND_LABELS,
  getMyApplication,
  MAX_FEE_ITEMS,
  myDocumentLink,
  SOLICITOR_REGIONS,
  SOLICITOR_WORK_TYPES,
} from "@/services/solicitorMembership/membership";
import { mySupportMessages } from "@/services/solicitorMembership/supportChat";

import { sendSupportAction } from "./actions";

import {
  DocumentUploader,
  FeeScheduleForm,
  FirmDetailsForm,
  RemoveDocument,
  SubmitApplication,
  type FeeRow,
} from "./ApplicationForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Solicitor — Application", robots: { index: false } };

const money = (pence: bigint | null) =>
  pence == null ? "" : (Number(pence) / 100).toFixed(2).replace(/\.00$/, "");
const pounds = (pence: bigint) => `£${(Number(pence) / 100).toLocaleString("en-GB")}`;
const day = (value: Date | null) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "Europe/London",
      }).format(value)
    : "—";

const STATUS: Record<SolicitorApplicationStatus, { label: string; text: string }> = {
  DRAFT: {
    label: "Not sent yet",
    text: "Add your firm details, documents and fixed fees, then send your application.",
  },
  SUBMITTED: {
    label: "With PropLink",
    text: "PropLink is checking your application. You'll get an email when it is decided.",
  },
  CHANGES_REQUESTED: {
    label: "Changes needed",
    text: "Make the changes PropLink asked for below, then send your application again.",
  },
  APPROVED: {
    label: "Approved",
    text: "You can subscribe and be invited to bid on projects. Fee changes need PropLink's check.",
  },
  REJECTED: {
    label: "Not approved",
    text: "PropLink could not approve this application.",
  },
};

/**
 * The Solicitor's application (ADR-095, Brief v3.0 §6): firm details,
 * documents uploaded in the app, the fixed fee schedule, then sending it to
 * PropLink for review.
 */
export default async function SolicitorApplicationPage() {
  const session = await requirePageRole(Role.SOLICITOR);
  const actor = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const view = await getMyApplication(actor);
  if (!view) return null;
  const support = await mySupportMessages(actor);
  const { application, documents, schedules, editable, missing, legacy } = view;
  const status = STATUS[application.status];
  const approved = application.status === SolicitorApplicationStatus.APPROVED;
  const links = await Promise.all(
    documents.map(async (d) => {
      if (d.byAdmin) return null;
      const link = await myDocumentLink(actor, d.id);
      return link.ok ? link.data.url : null;
    }),
  );
  const latest = schedules.latest;
  const feeRows: FeeRow[] =
    latest?.items.map((i) => ({
      kind: i.kind,
      label: i.label,
      amount: money(i.amountGBP),
    })) ?? [];
  const canChangeFees = editable || (approved && !schedules.pending);

  return (
    <>
      <PortalSection title="Your application">
        <div
          className="space-y-2 rounded-2xl border border-line bg-white p-5"
          data-testid="application-status"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{status.label}</Badge>
            {application.submittedAt && (
              <span className="text-sm text-muted">
                Sent {day(application.submittedAt)}
              </span>
            )}
          </div>
          <p className="text-sm text-body">{status.text}</p>
          {legacy && application.status === SolicitorApplicationStatus.DRAFT && (
            <p className="text-sm text-muted">
              You already act on PropLink projects, so you keep that access. Add your
              details and fee schedule so you can be invited to bid on new projects.
            </p>
          )}
          {application.decisionNote && (
            <p className="rounded-xl bg-pale/60 p-3 text-sm text-body">
              <strong>PropLink&apos;s note:</strong> {application.decisionNote}
            </p>
          )}
          {approved && (
            <Link href="/account/billing" className="text-sm font-semibold text-accent">
              Subscribe →
            </Link>
          )}
        </div>
      </PortalSection>

      <PortalSection title="Firm and regulation">
        <FirmDetailsForm
          editable={editable}
          regions={SOLICITOR_REGIONS}
          workTypes={SOLICITOR_WORK_TYPES}
          defaults={{
            firmName: application.firmName ?? "",
            sraFirmNumber: application.sraFirmNumber ?? "",
            sraSolicitorId: application.sraSolicitorId ?? "",
            officeAddress: application.officeAddress ?? "",
            regions: application.regions,
            experienceYears: application.experienceYears?.toString() ?? "",
            workTypes: application.workTypes,
            insurerName: application.insurerName ?? "",
            insuranceCover: money(application.insuranceCoverGBP),
            insuranceRenewsOn:
              application.insuranceRenewsOn?.toISOString().slice(0, 10) ?? "",
          }}
        />
      </PortalSection>

      <PortalSection title="Documents">
        <p className="mb-4 text-sm text-muted">
          Upload here, never by email. Needed: your SRA authorisation and your
          professional indemnity insurance certificate.
        </p>
        <ul className="mb-5 divide-y divide-line rounded-2xl border border-line bg-white">
          {documents.length === 0 && (
            <li className="p-4 text-sm text-muted">None yet.</li>
          )}
          {documents.map((d, i) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
              data-testid="application-document"
            >
              <span>
                <strong className="text-primary">{DOCUMENT_KIND_LABELS[d.kind]}</strong>
                <span className="text-muted"> · {d.file.originalName}</span>
                {d.byAdmin && <span className="text-muted"> · added by PropLink</span>}
              </span>
              <span className="flex items-center gap-3">
                {links[i] && (
                  <a href={links[i]!} className="font-semibold text-accent">
                    Download
                  </a>
                )}
                {editable && !d.byAdmin && <RemoveDocument documentId={d.id} />}
              </span>
            </li>
          ))}
        </ul>
        {editable && (
          <DocumentUploader
            kinds={Object.entries(DOCUMENT_KIND_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        )}
      </PortalSection>

      <PortalSection title="Fixed fee schedule">
        <p className="mb-4 text-sm text-muted">
          Your fixed fees and usual disbursements (for example searches and Land Registry
          fees). PropLink checks them before approval; each project then confirms the
          exact fee in its agreement.
        </p>
        {schedules.published && (
          <div className="mb-5 rounded-2xl border border-line bg-white p-4 text-sm">
            <p className="font-semibold text-primary">
              Published: version {schedules.published.version}
            </p>
            <ul className="mt-2 space-y-1">
              {schedules.published.items.map((item) => (
                <li key={item.position} className="flex justify-between gap-4">
                  <span>
                    {item.label}
                    {item.kind === "DISBURSEMENT" && (
                      <span className="text-muted"> (disbursement)</span>
                    )}
                  </span>
                  <span className="font-medium">{pounds(item.amountGBP)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {schedules.pending && (
          <p className="mb-4 text-sm text-body" data-testid="fee-pending">
            Version {schedules.pending.version} is waiting for PropLink&apos;s check.
          </p>
        )}
        {canChangeFees ? (
          <FeeScheduleForm
            rows={feeRows}
            slots={Math.min(MAX_FEE_ITEMS, Math.max(6, feeRows.length + 2))}
          />
        ) : null}
      </PortalSection>

      {editable && (
        <PortalSection title="Send">
          {missing.length > 0 ? (
            <div className="mb-4 text-sm text-body" data-testid="application-missing">
              <p className="font-medium text-primary">Still needed:</p>
              <ul className="mt-1 list-disc pl-5">
                {missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mb-4 text-sm text-body">Everything is ready to send.</p>
          )}
          <SubmitApplication disabled={missing.length > 0} />
        </PortalSection>
      )}

      <div id="support">
        <PortalSection title="Questions for PropLink">
          <p className="mb-4 text-sm text-body">
            Ask the PropLink team about your application. Send documents with the uploader
            above, not here.
          </p>
          <SupportThread
            viewer="applicant"
            send={sendSupportAction}
            emptyText="No messages yet."
            messages={support.map((m) => ({
              ...m,
              createdAt: m.createdAt.toISOString(),
            }))}
          />
        </PortalSection>
      </div>
    </>
  );
}
