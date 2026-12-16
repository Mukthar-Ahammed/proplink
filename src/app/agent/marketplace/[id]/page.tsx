import Link from "next/link";
import { notFound } from "next/navigation";

import {
  AlertIcon,
  ArrowIcon,
  IconChip,
  InvestorSectionTitle,
} from "@/components/investor/InvestorUi";
import {
  DetailHeader,
  DetailTabs,
  FactList,
  KeyFacts,
  Panel,
  TabBody,
  pickTab,
  type DetailTab,
} from "@/components/portal/Detail";
import { Badge } from "@/components/ui/badge";
import {
  AgentProposalFeeType,
  AgentProposalStatus,
  Role,
  SiteVisitStatus,
} from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { conditionTagLabel } from "@/lib/landlordListingOptions";
import { formatLondon, toLondonLocalInput } from "@/lib/londonTime";
import { formatPence, getMarketplaceListing } from "@/services/landlord/marketplace";

import {
  AnswerForm,
  ProposalForm,
  WithdrawProposal,
  type ProposalDefaults,
} from "./ProposalForms";
import { CompetitionBanner } from "./CompetitionBanner";
import { RequestVisitForm, VisitControls } from "./VisitForms";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Agent — Landlord listing",
  robots: { index: false },
};

const OUTCOME: Record<string, string> = {
  REFURBISHMENT: "Refurbishment",
  DEVELOPMENT_JV: "Development joint venture",
};
const PROPOSAL: Record<string, string> = {
  SUBMITTED: "Proposal sent",
  DECLINED: "Declined",
  SELECTED: "Chosen",
};
const PROPOSAL_TONE: Record<string, "intel" | "default" | "success"> = {
  SUBMITTED: "intel",
  DECLINED: "default",
  SELECTED: "success",
};

const VISIT_LABEL: Record<string, string> = {
  REQUESTED: "Visit requested",
  CONFIRMED: "Visit confirmed",
  DECLINED: "Visit declined",
  CANCELLED: "Visit cancelled",
  EXPIRED: "Visit request expired",
  COMPLETED: "Visited",
  DISPUTED: "Visit disputed",
  NO_SHOW: "Visit did not take place",
};
const VISIT_TONE: Record<string, "intel" | "default" | "success" | "warning"> = {
  REQUESTED: "intel",
  CONFIRMED: "success",
  COMPLETED: "success",
  DISPUTED: "warning",
  NO_SHOW: "warning",
};

const PRIMARY_LINK =
  "inline-flex items-center rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-strong";

const plainPounds = (pence: bigint | null) =>
  pence === null ? "" : (Number(pence) / 100).toFixed(2).replace(/\.00$/, "");

/**
 * One approved private listing for a verified Agent, with their proposal.
 * Tabs (ADR-080): The property · Your proposal · Landlord questions.
 */
export default async function AgentMarketplaceListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const session = await requirePageRole(Role.AGENT);
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const result = await getMarketplaceListing(
    {
      profileId: session.user.authUserId,
      legacyUserId: session.user.id,
      role: session.user.role,
    },
    id,
  );
  if (!result.ok) {
    if (result.status === 404) notFound();
    return (
      <section className="space-y-5">
        <InvestorSectionTitle title="Landlord" tail="listing" />
        <div className="flex items-start gap-3 rounded-3xl border border-warning/25 bg-warning/5 p-5 sm:p-6">
          <IconChip tone="warning">
            <AlertIcon />
          </IconChip>
          <div className="min-w-0">
            <p className="text-sm leading-relaxed text-body">{result.error}</p>
            <Link
              href="/agent/company"
              className="group mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:text-accent-strong"
            >
              Check your company
              <ArrowIcon className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </Link>
          </div>
        </div>
      </section>
    );
  }
  const listing = result.data;
  const mine = listing.myProposal;
  // ADR-092: in a competition round the form is open only while offers are.
  const competition = listing.competition;
  const competitive = competition !== null && competition.phase !== "legacy";
  const open = competitive
    ? listing.canPropose
    : !mine ||
      mine.status === AgentProposalStatus.SUBMITTED ||
      mine.status === AgentProposalStatus.WITHDRAWN;
  const defaults: ProposalDefaults = {
    valuation: mine ? plainPounds(mine.valuationGBP) : "",
    feeType: mine?.feeType === AgentProposalFeeType.FIXED ? "FIXED" : "PERCENT",
    feePercent: mine?.feeBasisPoints ? String(mine.feeBasisPoints / 100) : "",
    feeAmount: mine ? plainPounds(mine.feeGBP) : "",
    contractMonths: mine ? String(mine.contractMonths) : "6",
    timelineWeeks: mine?.timelineWeeks ? String(mine.timelineWeeks) : "",
    terms: mine?.terms ?? "",
    pitch: mine?.pitch ?? "",
  };
  const sent = mine && mine.status !== AgentProposalStatus.WITHDRAWN;
  const path = `/agent/marketplace/${listing.id}`;
  const questions = mine?.questions ?? [];
  const unanswered =
    mine?.status === AgentProposalStatus.SUBMITTED
      ? questions.filter((question) => !question.answer).length
      : 0;
  const kind = [
    listing.propertyKind === "LAND" ? "Land" : "Property",
    listing.propertyType,
  ]
    .filter(Boolean)
    .join(" · ");

  // ADR-084: visit first, then propose (OD-39).
  const visit = listing.myVisit;
  const visitOpen =
    visit?.status === SiteVisitStatus.REQUESTED ||
    visit?.status === SiteVisitStatus.CONFIRMED;
  const visitDone =
    visit?.status === SiteVisitStatus.COMPLETED ||
    visit?.status === SiteVisitStatus.DISPUTED;
  const now = new Date();
  const canMarkDone =
    visit?.status === SiteVisitStatus.CONFIRMED &&
    !!visit.confirmedSlot &&
    visit.confirmedSlot.getTime() <= now.getTime();
  const proposalLocked = !listing.canPropose && !sent;

  const tabs: DetailTab[] = [
    { key: "property", label: "The property" },
    {
      key: "visit",
      label: "Site visit",
      // ADR-092: in a round only a shortlisted agent can act on a visit.
      attention: competitive
        ? (listing.canRequestVisit && !visitOpen && !visitDone) || canMarkDone
        : !visit || !(visitOpen || visitDone) || canMarkDone,
    },
    {
      key: "proposal",
      label: sent ? "Your proposal" : "Send a proposal",
      attention: !sent && listing.canPropose,
    },
  ];
  if (questions.length > 0) {
    tabs.push({
      key: "questions",
      label: "Landlord questions",
      count: questions.length,
      attention: unanswered > 0,
    });
  }
  const tab = pickTab(query.tab, tabs);

  return (
    <>
      <DetailHeader
        back={{ href: "/agent/marketplace", label: "All listings" }}
        eyebrow="Private landlord listing"
        title={listing.title}
        badges={
          <>
            {sent ? (
              <Badge tone={PROPOSAL_TONE[mine.status] ?? "default"}>
                {PROPOSAL[mine.status] ?? mine.status}
              </Badge>
            ) : (
              <Badge tone="warning">No proposal sent</Badge>
            )}
            {unanswered > 0 ? (
              <Badge tone="warning">
                {unanswered} question{unanswered === 1 ? "" : "s"} to answer
              </Badge>
            ) : null}
          </>
        }
        subtitle="Private listing, approved by PropLink. Do not share it outside PropLink. The landlord's identity and documents are shared only once they choose an agent."
        actions={
          proposalLocked ? (
            !competitive && tab !== "visit" && !visitOpen ? (
              <Link href={`${path}?tab=visit`} scroll={false} className={PRIMARY_LINK}>
                Request a visit
              </Link>
            ) : null
          ) : open && tab !== "proposal" ? (
            <Link href={`${path}?tab=proposal`} scroll={false} className={PRIMARY_LINK}>
              {sent ? "Edit proposal" : "Send a proposal"}
            </Link>
          ) : null
        }
      />
      {competition && (
        <div className="mt-6">
          <CompetitionBanner competition={competition} hasOffer={Boolean(sent)} />
        </div>
      )}

      <KeyFacts
        items={[
          {
            label: "Location",
            value:
              [listing.city, listing.postcode ?? listing.district]
                .filter(Boolean)
                .join(", ") || "—",
          },
          { label: "Kind", value: kind },
          {
            label: "Land area",
            value: listing.landAreaSqm ? `${listing.landAreaSqm} m²` : "—",
          },
          {
            label: "Landlord wants",
            value: listing.desiredOutcome ? OUTCOME[listing.desiredOutcome] : "—",
          },
          {
            label: "Your valuation",
            value: sent ? formatPence(mine.valuationGBP) : "—",
            hint: sent
              ? `sent ${mine.submittedAt.toISOString().slice(0, 10)}`
              : undefined,
          },
        ]}
      />

      <DetailTabs basePath={path} tabs={tabs} current={tab} label="Listing sections" />

      {tab === "property" && (
        <TabBody>
          {listing.photos.length > 0 && (
            <Panel title="Photos">
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {listing.photos.map((url, index) => (
                  <li
                    key={url}
                    className="overflow-hidden rounded-2xl border border-line bg-surface"
                  >
                    {/* Signed, short-lived, access-checked link; not optimisable by next/image. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={url}
                      alt={`Photo ${index + 1}`}
                      className="aspect-[4/3] w-full object-cover"
                    />
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <Panel title="Property details">
            <FactList
              items={[
                {
                  label: "Address",
                  value: listing.addressVisible
                    ? [listing.addressLine1, listing.city, listing.postcode]
                        .filter(Boolean)
                        .join(", ")
                    : `${[listing.city, listing.district].filter(Boolean).join(", ")}. The full address is shared once the landlord accepts you.`,
                },
                { label: "Kind", value: kind },
                {
                  label: "Land area",
                  value: listing.landAreaSqm ? `${listing.landAreaSqm} m²` : null,
                },
                {
                  label: "Landlord wants",
                  value: listing.desiredOutcome ? OUTCOME[listing.desiredOutcome] : null,
                },
                { label: "Description", value: listing.description, wide: true },
                {
                  label: "Landlord reports",
                  value:
                    [
                      ...listing.conditionTags.map(conditionTagLabel),
                      listing.conditionNote,
                    ]
                      .filter(Boolean)
                      .join("; ") || null,
                },
                { label: "Known defects", value: listing.defects },
                { label: "Work required", value: listing.requiredWork },
              ]}
            />
          </Panel>
        </TabBody>
      )}

      {tab === "visit" && (
        <TabBody>
          <Panel
            title="Site visit"
            description={
              competitive
                ? "A free valuation visit for shortlisted agents. The landlord sees your request and picks a time; once they accept, you see the full address."
                : "Visit the property before you propose. The landlord sees your request and picks a time; once they accept, you see the full address."
            }
            tone={
              (competitive
                ? listing.canRequestVisit && !visitOpen && !visitDone
                : !visit) || canMarkDone
                ? "attention"
                : "default"
            }
          >
            <div className="space-y-5">
              {visit && (
                <div className="space-y-2 text-sm text-body">
                  <p>
                    <Badge tone={VISIT_TONE[visit.status] ?? "default"}>
                      {VISIT_LABEL[visit.status] ?? visit.status}
                    </Badge>
                  </p>
                  {visit.status === SiteVisitStatus.REQUESTED && (
                    <p>
                      You suggested:{" "}
                      {visit.proposedSlots.map((slot) => formatLondon(slot)).join(" · ")}{" "}
                      (UK time). Waiting for the landlord.
                    </p>
                  )}
                  {visit.confirmedSlot &&
                    (visit.status === SiteVisitStatus.CONFIRMED || visitDone) && (
                      <p>
                        <span className="font-semibold text-primary">
                          {formatLondon(visit.confirmedSlot)}
                        </span>{" "}
                        (UK time)
                      </p>
                    )}
                  {visit.status === SiteVisitStatus.CONFIRMED &&
                    listing.addressVisible && (
                      <p>
                        Address:{" "}
                        <span className="font-semibold text-primary">
                          {[listing.addressLine1, listing.city, listing.postcode]
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                      </p>
                    )}
                  {visit.accessNotes && (
                    <p className="rounded-2xl border border-line bg-surface p-3">
                      Access notes from the landlord: {visit.accessNotes}
                    </p>
                  )}
                  {visit.responseReason &&
                    (visit.status === SiteVisitStatus.DECLINED ||
                      visit.status === SiteVisitStatus.CANCELLED) && (
                      <p className="text-muted">Reason: {visit.responseReason}</p>
                    )}
                  {visit.status === SiteVisitStatus.CONFIRMED && !canMarkDone && (
                    <p className="text-muted">
                      After the visit time, come back and mark it as done to send your
                      proposal.
                    </p>
                  )}
                  {visit.status === SiteVisitStatus.DISPUTED && (
                    <p className="text-warning">
                      The landlord says this visit didn&apos;t happen. PropLink is
                      reviewing it.
                    </p>
                  )}
                </div>
              )}
              {visit?.status === SiteVisitStatus.COMPLETED && (
                <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-accent/20 bg-pale/60 p-4">
                  <p className="text-sm text-body">
                    Record what you found (facts, condition, works, photos). The landlord
                    reads it beside your proposal.
                  </p>
                  <Link href={`/agent/reports/${listing.id}`} className={PRIMARY_LINK}>
                    Write your property report
                  </Link>
                </div>
              )}
              {visitOpen && visit && (
                <VisitControls
                  listingId={listing.id}
                  visitId={visit.id}
                  canMarkDone={canMarkDone}
                  canCancel
                />
              )}
              {!visitOpen && !visitDone && !listing.canRequestVisit && (
                <p className="text-sm text-body" data-testid="visit-shortlist-only">
                  Visits are for shortlisted agents. Once offers close, the landlord
                  shortlists up to three agents for a free valuation visit; you can
                  request yours here if you are one of them.
                </p>
              )}
              {!visitOpen && !visitDone && listing.canRequestVisit && (
                <div className={visit ? "border-t border-line pt-5" : undefined}>
                  <RequestVisitForm
                    listingId={listing.id}
                    min={toLondonLocalInput(new Date(now.getTime() + 86_400_000))}
                    max={toLondonLocalInput(new Date(now.getTime() + 30 * 86_400_000))}
                  />
                </div>
              )}
            </div>
          </Panel>
        </TabBody>
      )}

      {tab === "proposal" && proposalLocked && competitive && (
        <TabBody>
          <Panel title="Offers have closed">
            <p className="text-sm text-body">
              Offers for this property have closed and the landlord is choosing. If the
              property comes back to the pool, a new round opens and you can offer then.
            </p>
          </Panel>
        </TabBody>
      )}
      {tab === "proposal" && proposalLocked && !competitive && (
        <TabBody>
          <Panel title="Send a proposal" tone="attention">
            <p className="text-sm text-body">
              Visit the property first. Request a visit on the{" "}
              <Link
                href={`${path}?tab=visit`}
                scroll={false}
                className="font-semibold text-accent underline"
              >
                Site visit
              </Link>{" "}
              tab; once the landlord accepts and you&apos;ve marked it as done, you can
              send your proposal here.
            </p>
          </Panel>
        </TabBody>
      )}

      {tab === "proposal" && !proposalLocked && (
        <TabBody>
          <Panel
            title={sent ? "Your proposal" : "Send a proposal"}
            description={
              sent
                ? undefined
                : "Your valuation, fee and terms. The landlord compares proposals and chooses one agent."
            }
            tone={!sent ? "attention" : "default"}
          >
            <div className="space-y-5">
              {mine?.status === AgentProposalStatus.DECLINED && (
                <p className="text-sm text-body">The landlord declined your proposal.</p>
              )}
              {mine?.status === AgentProposalStatus.SELECTED && (
                <p className="text-sm font-semibold text-success">
                  The landlord chose you.
                </p>
              )}
              {sent && (
                <p className="text-sm text-muted">
                  Valuation{" "}
                  <span className="font-semibold text-primary tabular-nums">
                    {formatPence(mine.valuationGBP)}
                  </span>{" "}
                  · sent {mine.submittedAt.toISOString().slice(0, 10)}
                </p>
              )}
              {open && (
                <div className={sent ? "border-t border-line pt-5" : undefined}>
                  <ProposalForm
                    listingId={listing.id}
                    defaults={defaults}
                    editing={mine?.status === AgentProposalStatus.SUBMITTED}
                    competitive={competitive}
                  />
                </div>
              )}
              {mine?.status === AgentProposalStatus.SUBMITTED && (
                <div className="border-t border-line pt-5">
                  <WithdrawProposal listingId={listing.id} proposalId={mine.id} />
                </div>
              )}
            </div>
          </Panel>
        </TabBody>
      )}

      {tab === "questions" && mine && (
        <TabBody>
          <Panel
            title="Landlord questions"
            description="Questions the landlord asked about your proposal."
            tone={unanswered > 0 ? "attention" : "default"}
          >
            <ul className="divide-y divide-line">
              {questions.map((question) => (
                <li key={question.id} className="space-y-2 py-4">
                  <p className="text-sm font-semibold text-primary">
                    {question.question}
                  </p>
                  {question.answer ? (
                    <p className="rounded-2xl border border-line bg-surface p-3 text-sm text-body">
                      Your answer: {question.answer}
                    </p>
                  ) : mine.status === AgentProposalStatus.SUBMITTED ? (
                    <AnswerForm listingId={listing.id} questionId={question.id} />
                  ) : null}
                </li>
              ))}
            </ul>
          </Panel>
        </TabBody>
      )}
    </>
  );
}
