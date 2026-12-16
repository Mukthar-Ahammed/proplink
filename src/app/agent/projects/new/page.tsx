import Link from "next/link";
import { notFound } from "next/navigation";

import {
  ArrowIcon,
  ArrowLink,
  ChartIcon,
  IconChip,
} from "@/components/investor/InvestorUi";
import { ProjectTermsForm } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { publishingPrice } from "@/services/landlord/priceAgreement";
import { reportPrefill } from "@/services/landlord/propertyReports";
import { PROJECT_RESPONSIBILITY_NOTICE } from "@/services/projects/common";
import { publishableMandates } from "@/services/projects/projects";

import { publishProjectAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Agent — Publish to investors",
  robots: { index: false },
};

/**
 * Publish an active mandate to the Investor Portal (Phase 4 Task 1, TRD
 * AG-5; acceptance criterion 5). Investors see only what the mandate's
 * disclosure allows (ADR-040).
 */
export default async function PublishProjectPage({
  searchParams,
}: {
  searchParams: Promise<{ mandate?: string }>;
}) {
  const session = await requirePageRole(Role.AGENT);
  const { mandate: mandateId } = await searchParams;
  const mandates = await publishableMandates({
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  });
  const mandate = mandates.find((candidate) => candidate.id === mandateId);
  if (!mandate) notFound();
  // ADR-085: start from the Agent's own submitted report (text only; the
  // money terms are always typed here, and the private valuation never is).
  const report = await reportPrefill(session.user.authUserId, mandate.listing.id);
  // ADR-093: the landlord agreed the price and the report carries the future vision.
  const gate = await publishingPrice(mandate.id);
  const plain = (pence: bigint | string | null | undefined) =>
    pence === null || pence === undefined
      ? undefined
      : (Number(BigInt(pence)) / 100).toFixed(2).replace(/\.00$/, "");
  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <Link
          href="/agent/projects"
          className="group inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:text-accent-strong"
        >
          <ArrowIcon className="h-4 w-4 rotate-180 transition-transform group-hover:-translate-x-0.5" />
          All projects
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <IconChip>
              <ChartIcon />
            </IconChip>
            <div className="min-w-0">
              <p className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">
                Publish to investors
              </p>
              <h2 className="font-display mt-0.5 text-2xl leading-tight font-semibold tracking-[-0.02em] break-words text-primary sm:text-[1.75rem]">
                {`Publish: ${mandate.listing.title}`}
              </h2>
            </div>
          </div>
          <ArrowLink href={`/agent/mandates/${mandate.id}`}>
            Choose what investors see
          </ArrowLink>
        </div>
      </div>

      <div className="rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-7">
        <p className="mb-6 rounded-2xl border border-accent/20 bg-pale/70 p-4 text-sm leading-relaxed text-body">
          Investors see your title and summary, these terms, your latest submitted
          property report (never your valuation) and only the landlord details you ticked
          on the mandate. The project waits for its Lead Investor before co-investors can
          pledge.
        </p>
        {gate.ok ? (
          <ProjectTermsForm
            action={publishProjectAction}
            hidden={{ mandateId: mandate.id }}
            defaults={{
              ...(report
                ? { title: report.title, summary: report.description.slice(0, 4000) }
                : {}),
              purchase: plain(gate.priceGBP),
              marketValue: plain(report?.forecastSaleGBP),
            }}
            purchaseLocked
            submitLabel="Publish to the Investor Portal"
            notice={PROJECT_RESPONSIBILITY_NOTICE}
          />
        ) : (
          <div
            className="space-y-3 rounded-2xl border border-warning/30 bg-warning/5 p-5 text-sm text-body"
            data-testid="publish-blocked"
          >
            <p className="font-semibold text-primary">Not ready to publish yet</p>
            <p>{gate.error}.</p>
            <p className="text-muted">
              Investors see the price the landlord agreed and your future vision: an
              itemised budget, target finish date and forecast sale value with comparable
              sales.
            </p>
            <Link
              href={`/agent/reports/${mandate.listing.id}`}
              className="inline-flex font-semibold text-accent hover:text-accent-strong"
            >
              Open your property report
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
