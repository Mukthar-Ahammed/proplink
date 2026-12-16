import type { PortalNavItem } from "@/components/portal/PortalShell";
import { InvestorType } from "@/generated/prisma/enums";

/**
 * Investor navigation. Phase 4 (ADR-044): every investor uses the Investor
 * Portal's projects whatever their legacy subtype; Lead / Co-Investor is a
 * per-project role. The legacy Syndicate Deals page is replaced by Projects.
 * The Flipper (investor-buys) workspace is retired: Developer Brief v3.0 §2
 * makes PropLink refurbishment-only (ADR-094, OD-59); its routes return 404.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function getInvestorNav(_investorType: InvestorType | null): PortalNavItem[] {
  const nav: PortalNavItem[] = [
    { href: "/investor", label: "Dashboard" },
    { href: "/investor/projects", label: "Projects" },
    { href: "/investor/saved", label: "Saved" },
    { href: "/messages", label: "Messages" },
  ];
  nav.push(
    { href: "/investor/kyc", label: "Identity & Verification" },
    { href: "/account/reviews", label: "Reviews" },
    { href: "/account/results", label: "Your results" },
    { href: "/investor/profile", label: "My profile" },
    { href: "/account/notifications", label: "Notifications" },
  );
  return nav;
}

export const INVESTOR_NAV: PortalNavItem[] = [{ href: "/investor", label: "Dashboard" }];
