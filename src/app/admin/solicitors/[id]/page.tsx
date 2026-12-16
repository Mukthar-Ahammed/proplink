import Link from "next/link";
import { notFound } from "next/navigation";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { getFirm, SRA_REGISTER_URL } from "@/services/projects/solicitorFirms";

import { day, FIRM_LABEL, FIRM_TONE } from "../firmLabels";
import { ApproveFirmForm, EditFirmForm, FirmStatusForm } from "../Forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Solicitor firm | PropLink" };

const isoDay = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : "");

/**
 * One panel firm (ADR-086): its details, the SRA check, its status and every
 * appointment made from it. Suspending lists the live projects for an Admin
 * to decide; nothing is cut off automatically.
 */
export default async function AdminSolicitorFirmPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requireAdminPagePermission("SOLICITOR_MANAGEMENT");
  const actor = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const { id } = await params;
  const firm = await getFirm(actor, id);
  if (!firm) notFound();
  const live = firm.appointments.filter(
    (a) => a.status === "INVITED" || a.status === "ACTIVE",
  );
  const removed = firm.status === "REMOVED";

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={firm.name}
        description={
          firm.sraNumber ? `SRA number ${firm.sraNumber}` : "No SRA number yet"
        }
        badge={{
          label: FIRM_LABEL[firm.status],
          tone: firm.status === "REMOVED" ? "neutral" : FIRM_TONE[firm.status],
        }}
        action={
          <Link
            href="/admin/solicitors"
            className="text-sm font-semibold text-accent hover:text-accent-strong"
          >
            Back to the panel
          </Link>
        }
      />

      {firm.status !== "APPROVED" && live.length > 0 && (
        <Card>
          <CardTitle>Live projects need a decision</CardTitle>
          <CardBody>
            <p className="mb-3 text-sm text-body">
              This firm is not approved at the moment but still has{" "}
              {live.length === 1
                ? "a live appointment"
                : `${live.length} live appointments`}
              . Its pending invitations can&apos;t be accepted. Open each project and
              either keep the Solicitor while the firm is checked again, or close the
              appointment and appoint a Solicitor from another firm.
            </p>
            <ul
              className="list-inside list-disc text-sm"
              data-testid="firm-live-projects"
            >
              {live.map((a) => (
                <li key={a.id}>
                  <Link
                    href={`/admin/projects/${a.project.id}?tab=solicitor`}
                    className="text-accent underline"
                  >
                    {a.project.title}
                  </Link>{" "}
                  · {a.name} · {a.status === "ACTIVE" ? "active" : "invited"}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      <Card>
        <CardTitle>SRA check</CardTitle>
        <CardBody>
          {firm.checkedAt ? (
            <p className="mb-3 text-sm text-body" data-testid="firm-check">
              Last checked {day(firm.checkedAt)} by {firm.checker?.name ?? "an Admin"}:{" "}
              {firm.checkNote}
            </p>
          ) : (
            <p className="mb-3 text-sm text-muted">Not checked yet.</p>
          )}
          {firm.statusReason && firm.status !== "APPROVED" && (
            <p className="mb-3 text-sm text-body">
              {FIRM_LABEL[firm.status]} {day(firm.statusChangedAt)} by{" "}
              {firm.changer?.name ?? "an Admin"}: {firm.statusReason}
            </p>
          )}
          {(firm.status === "PENDING" || firm.status === "SUSPENDED") && (
            <div className="space-y-3">
              <p className="text-sm text-muted">
                Look the firm up on the{" "}
                <a
                  href={SRA_REGISTER_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent underline"
                >
                  SRA register
                </a>{" "}
                before approving.
                {firm.sraNumber ? "" : " Add its SRA number below first."}
              </p>
              {firm.sraNumber && (
                <ApproveFirmForm
                  firmId={firm.id}
                  reinstate={firm.status === "SUSPENDED"}
                  insuranceRenewsOn={isoDay(firm.insuranceRenewsOn)}
                />
              )}
            </div>
          )}
        </CardBody>
      </Card>

      {!removed && (
        <Card>
          <CardTitle>Details</CardTitle>
          <CardBody>
            <EditFirmForm
              firmId={firm.id}
              values={{
                name: firm.name,
                sraNumber: firm.sraNumber ?? "",
                officeAddress: firm.officeAddress ?? "",
                contactEmail: firm.contactEmail ?? "",
                insuranceRenewsOn: isoDay(firm.insuranceRenewsOn),
              }}
            />
            {firm.status === "APPROVED" && (
              <p className="mt-2 text-xs text-muted">
                Changing the SRA number sends the firm back to &ldquo;needs
                checking&rdquo;.
              </p>
            )}
          </CardBody>
        </Card>
      )}

      <Card>
        <CardTitle>Appointments from this firm</CardTitle>
        <CardBody>
          {firm.appointments.length === 0 ? (
            <p className="text-sm text-muted">None yet.</p>
          ) : (
            <ul className="divide-y divide-line text-sm" data-testid="firm-appointments">
              {firm.appointments.map((a) => (
                <li key={a.id} className="py-2">
                  <Link
                    href={`/admin/projects/${a.project.id}?tab=solicitor`}
                    className="font-semibold text-primary hover:text-accent"
                  >
                    {a.project.title}
                  </Link>{" "}
                  · {a.name} ({a.email}) · {a.status.toLowerCase()} · from{" "}
                  {day(a.invitedAt)}
                  {a.endedAt ? ` to ${day(a.endedAt)}` : ""}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      {!removed && (
        <Card>
          <CardTitle>
            {firm.status === "APPROVED" ? "Suspend or remove" : "Remove"}
          </CardTitle>
          <CardBody>
            <div className="grid gap-6 sm:grid-cols-2">
              {firm.status === "APPROVED" && (
                <div className="space-y-2">
                  <p className="text-sm text-muted">
                    Suspending stops new appointments and blocks pending invitations.
                    Solicitors already working keep access until you decide each project.
                  </p>
                  <FirmStatusForm firmId={firm.id} intent="suspend" />
                </div>
              )}
              <div className="space-y-2">
                <p className="text-sm text-muted">
                  Removing is permanent and only possible once no project is using the
                  firm. Its history stays.
                </p>
                <FirmStatusForm firmId={firm.id} intent="remove" />
              </div>
            </div>
          </CardBody>
        </Card>
      )}

      <p className="text-xs text-muted">
        Added {day(firm.createdAt)} by {firm.creator.name ?? "an Admin"}.
      </p>
    </div>
  );
}
