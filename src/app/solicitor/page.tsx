import { AchievementsPanel } from "@/components/reputation/AchievementsPanel";
import Link from "next/link";

import { PortalSection } from "@/components/portal/PortalShell";
import { ActionButton } from "@/components/projects/ActionButton";
import { Role } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { solicitorInvitations } from "@/services/projects/solicitorCompetition";
import { solicitorDashboard } from "@/services/projects/solicitorDashboard";
import { listMyAppointments } from "@/services/projects/solicitors";
import { isApprovedSolicitor } from "@/services/solicitorMembership/membership";

import { instructionAction } from "./actions";
import { ProjectCards } from "./ProjectCards";
import { SolicitorBids } from "./SolicitorBids";

export const dynamic = "force-dynamic";
export const metadata = { title: "Solicitor — Projects", robots: { index: false } };

const day = (value: Date | null) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "Europe/London",
      }).format(value)
    : "—";

/**
 * The Solicitor's home (ADR-086 S2): new instructions to accept or decline,
 * the projects they are appointed to, and finished ones. Each project opens
 * only while that appointment is ACTIVE.
 */
export default async function SolicitorHomePage() {
  const session = await requirePageRole(Role.SOLICITOR);
  const actor = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const mine = (await listMyAppointments(actor)) ?? {
    pending: [],
    active: [],
    closed: [],
  };
  // ADR-099: rounds the Solicitor may bid in, and their own bids.
  const bids = await solicitorInvitations(actor);
  const approved = await isApprovedSolicitor(session.user.authUserId);
  // V3-4 task 10: what each project needs from the Solicitor now.
  const cards = await solicitorDashboard(actor);

  return (
    <>
      {!approved && (
        <div
          className="mt-8 rounded-2xl border border-accent/25 bg-pale/60 p-5 text-sm text-body"
          data-testid="solicitor-apply-prompt"
        >
          <p className="font-semibold text-primary">Complete your application</p>
          <p className="mt-1">
            Add your firm details, documents and fixed fees. PropLink checks them before
            you can subscribe and be invited to bid on projects.
          </p>
          <Link
            href="/solicitor/application"
            className="mt-2 inline-block font-semibold text-accent"
          >
            Go to your application →
          </Link>
        </div>
      )}
      {mine.pending.length > 0 && (
        <PortalSection title="New instructions">
          <ul className="space-y-4" data-testid="solicitor-instructions">
            {mine.pending.map((row) => (
              <li key={row.id} className="rounded-2xl border border-line bg-white p-4">
                <p className="font-semibold text-primary">{row.project.title}</p>
                <p className="mb-3 text-sm text-muted">
                  For {row.firm} · answer by {day(row.expiresAt)}. You see the project
                  only after accepting.
                </p>
                <div className="flex flex-wrap items-start gap-6">
                  <ActionButton
                    action={instructionAction}
                    hidden={{ appointmentId: row.id, intent: "accept" }}
                    label="Accept instruction"
                  >
                    <label className="flex max-w-md items-start gap-2 text-sm text-body">
                      <input
                        type="checkbox"
                        name="noConflict"
                        required
                        className="mt-1"
                      />
                      <span>
                        I have checked for conflicts: neither I nor my firm has a conflict
                        of interest in acting for the investors on this project.
                      </span>
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <input
                        name="feeQuote"
                        inputMode="decimal"
                        maxLength={20}
                        placeholder="Fee quote £ (optional)"
                        aria-label="Fee quote in pounds"
                        className="w-44 rounded-lg border border-line px-2 py-1 text-sm"
                      />
                      <input
                        name="feeQuoteNote"
                        maxLength={500}
                        placeholder="What it covers (optional)"
                        aria-label="What the fee quote covers"
                        className="w-64 rounded-lg border border-line px-2 py-1 text-sm"
                      />
                    </div>
                    <p className="text-xs text-muted">
                      The fee is paid outside PropLink; the Lead Investor and agent see
                      the quote.
                    </p>
                  </ActionButton>
                  <ActionButton
                    action={instructionAction}
                    hidden={{ appointmentId: row.id, intent: "decline" }}
                    label="Decline"
                    tone="danger"
                  >
                    <input
                      name="reason"
                      required
                      minLength={3}
                      maxLength={500}
                      placeholder="Reason (e.g. conflict of interest)"
                      aria-label="Reason for declining"
                      className="w-72 rounded-lg border border-line px-2 py-1 text-sm"
                    />
                  </ActionButton>
                </div>
              </li>
            ))}
          </ul>
        </PortalSection>
      )}

      <SolicitorBids open={bids.open} mine={bids.mine} />

      <PortalSection title="Your projects">
        {mine.active.length === 0 ? (
          <p className="text-sm text-muted" data-testid="solicitor-no-project">
            You are not appointed to a project at the moment. Records of finished projects
            remain with PropLink.
          </p>
        ) : (
          <ProjectCards rows={cards} />
        )}
      </PortalSection>

      {mine.closed.length > 0 && (
        <PortalSection title="Finished appointments">
          <ul className="space-y-1 text-sm text-muted">
            {mine.closed.map((row) => (
              <li key={row.id}>
                <Link
                  href={`/solicitor/projects/${row.project.id}`}
                  className="font-medium text-primary hover:text-accent"
                >
                  {row.project.title}
                </Link>{" "}
                · {day(row.acceptedAt)} to {day(row.endedAt)} · records to read
              </li>
            ))}
          </ul>
        </PortalSection>
      )}

      {/* ADR-104 (Brief §5): achievements from system data. */}
      <div className="mt-8">
        <AchievementsPanel profileId={session.user.authUserId} role="SOLICITOR" />
      </div>
    </>
  );
}
