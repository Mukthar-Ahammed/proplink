import { PortalShell } from "@/components/portal/PortalShell";
import { requirePageRole } from "@/lib/authz";

/**
 * The Solicitor portal (Phase 4 Task 5, ADR-047). requirePageRole enforces
 * the role and the mandatory second factor (ADR-030); every page and action
 * also checks the Solicitor is ACTIVE on that project (one login may hold
 * several projects, ADR-086 S2).
 */
export default async function SolicitorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requirePageRole("SOLICITOR");
  return (
    <PortalShell
      eyebrow="Solicitor portal"
      title="Your projects,"
      titleTail="on record"
      standfirst="Agreements, funds status, costs and settlement for each project you are appointed to. You see a project only while you are its Solicitor. No money moves through PropLink."
      nav={[
        { href: "/solicitor", label: "Projects" },
        { href: "/solicitor/application", label: "Application" },
        { href: "/account/results", label: "Your results" },
        { href: "/account/profile", label: "My profile" },
        { href: "/account/notifications", label: "Notifications" },
      ]}
    >
      {children}
    </PortalShell>
  );
}
