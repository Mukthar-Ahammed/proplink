import Link from "next/link";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { ActionButton } from "@/components/projects/ActionButton";
import { penceToPoundsInput } from "@/components/projects/format";
import { updateFeeSettingsAction } from "@/components/projects/solicitorFeeActions";
import { areSolicitorFeePaymentsEnabled } from "@/env";
import { requireAdminPagePermission } from "@/lib/authz";
import {
  listFirms,
  SRA_REGISTER_URL,
  type FirmListFilter,
} from "@/services/projects/solicitorFirms";
import { getFeeSettings } from "@/services/solicitorFees/fees";

import { AddFirmForm } from "./Forms";
import { day, FIRM_LABEL, FIRM_TONE } from "./firmLabels";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Solicitor panel | PropLink" };

const FILTERS: { value: FirmListFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "PENDING", label: "Needs checking" },
  { value: "APPROVED", label: "Approved" },
  { value: "SUSPENDED", label: "Suspended" },
  { value: "REMOVED", label: "Removed" },
];

/**
 * The approved Solicitor firm panel (ADR-086, OD-41). Project Solicitors
 * are appointed only from approved firms.
 */
export default async function AdminSolicitorPanelPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const session = await requireAdminPagePermission("SOLICITOR_MANAGEMENT");
  const actor = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const { status } = await searchParams;
  const filter = FILTERS.some((f) => f.value === status)
    ? (status as FirmListFilter)
    : "all";
  const [firms, feeSettings] = await Promise.all([
    listFirms(actor, filter).then((rows) => rows ?? []),
    getFeeSettings(),
  ]);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Solicitor panel"
        description="Law firms checked against the SRA register. Each project's Solicitor is appointed from an approved firm. PropLink takes no referral fees from panel firms."
      />
      <Card>
        <CardTitle>Firms</CardTitle>
        <CardBody>
          <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Filter firms">
            {FILTERS.map((f) => (
              <Link
                key={f.value}
                href={f.value === "all" ? "/admin/solicitors" : `?status=${f.value}`}
                aria-current={filter === f.value ? "page" : undefined}
                className={
                  filter === f.value
                    ? "rounded-full bg-primary px-3 py-1 font-semibold text-white"
                    : "rounded-full border border-line px-3 py-1 text-body"
                }
              >
                {f.label}
              </Link>
            ))}
          </nav>
          {firms.length === 0 ? (
            <p className="text-sm text-muted">No firms here yet.</p>
          ) : (
            <ul className="divide-y divide-line" data-testid="firm-list">
              {firms.map((firm) => {
                const notApprovedLive =
                  firm.status !== "APPROVED" && firm.liveAppointments > 0;
                return (
                  <li
                    key={firm.id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3"
                  >
                    <Link
                      href={`/admin/solicitors/${firm.id}`}
                      className="font-semibold text-primary hover:text-accent"
                    >
                      {firm.name}
                    </Link>
                    <span className="text-sm text-muted">
                      {firm.sraNumber ? `SRA ${firm.sraNumber}` : "No SRA number"}
                    </span>
                    <Badge tone={FIRM_TONE[firm.status]}>{FIRM_LABEL[firm.status]}</Badge>
                    {firm.liveAppointments > 0 && (
                      <span className="text-sm text-body">
                        {firm.liveAppointments} live project
                        {firm.liveAppointments === 1 ? "" : "s"}
                      </span>
                    )}
                    {notApprovedLive && (
                      <Badge tone="danger">Live project needs a decision</Badge>
                    )}
                    {firm.insuranceDue && (
                      <Badge tone="warning">
                        Insurance renews {day(firm.insuranceRenewsOn)}
                      </Badge>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Card payment limits</CardTitle>
        <CardBody>
          <p className="mb-4 text-sm text-muted">
            The Lead Investor can pay a solicitor&apos;s invoiced fees by card, straight
            to the firm (ADR-087). Client money (deposit, completion) never goes by card.
            {areSolicitorFeePaymentsEnabled()
              ? ""
              : " Card payments are switched off on this deployment."}
          </p>
          <ActionButton
            action={updateFeeSettingsAction}
            hidden={{ path: "/admin/solicitors" }}
            label="Save limits"
          >
            <div className="grid max-w-lg gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm font-medium text-primary">
                Engagement fee, at most (£)
                <input
                  name="maxEngagementFee"
                  required
                  inputMode="decimal"
                  defaultValue={penceToPoundsInput(feeSettings.maxEngagementFeeGBP)}
                  className="w-full rounded-lg border border-line bg-white px-2 py-1.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-sm font-medium text-primary">
                Any invoice, at most (£)
                <input
                  name="maxCardPayment"
                  required
                  inputMode="decimal"
                  defaultValue={penceToPoundsInput(feeSettings.maxCardPaymentGBP)}
                  className="w-full rounded-lg border border-line bg-white px-2 py-1.5 text-sm"
                />
              </label>
            </div>
          </ActionButton>
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Add a firm</CardTitle>
        <CardBody>
          <p className="mb-4 text-sm text-muted">
            A new firm starts as &ldquo;needs checking&rdquo;. Look it up on the{" "}
            <a
              href={SRA_REGISTER_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline"
            >
              SRA register
            </a>{" "}
            and approve it from its page.
          </p>
          <AddFirmForm />
        </CardBody>
      </Card>
    </div>
  );
}
