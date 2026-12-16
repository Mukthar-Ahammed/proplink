import { SubmitButton } from "@/components/ui/submit-button";
import Link from "next/link";
import { notFound } from "next/navigation";

import { KycStatus, LandlordListingStatus } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { db } from "@/lib/db";
import { conditionTagLabel } from "@/lib/landlordListingOptions";
import { formatLondon } from "@/lib/londonTime";
import { listVisitsForOwner } from "@/services/landlord/siteVisits";
import { listReportsForOwner } from "@/services/landlord/propertyReports";
import { formatPence } from "@/services/landlord/marketplace";
import { priceViewForOwner } from "@/services/landlord/priceAgreement";
import { PropertyReportView } from "@/components/listings/PropertyReportView";
import {
  AlertIcon,
  CheckIcon,
  ClockIcon,
  FileIcon,
  IconChip,
  PenIcon,
} from "@/components/investor/InvestorUi";
import {
  DetailColumns,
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
  EDITABLE,
  getOwnListing,
  missingForSubmission,
  WITHDRAWABLE,
} from "@/services/landlord/listings";
import { createDownloadLink } from "@/services/uploads/pipeline";

import { detachFileAction } from "../actions";
import { formatDate, STATUS_LABEL, STATUS_TONE } from "../status";
import {
  ConfirmAction,
  FileUploader,
  ListingFieldsForm,
  SubmitListing,
} from "./ListingEditor";
import { AgreePriceForm, AskingPriceForm, RicsOfferForm } from "./PriceForms";
import { RespondToVisit, VisitFollowUp } from "./VisitActions";

const VISIT_LABEL: Record<string, string> = {
  REQUESTED: "Wants to visit",
  CONFIRMED: "Visit confirmed",
  DECLINED: "Declined",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
  COMPLETED: "Visited",
  DISPUTED: "Disputed",
  NO_SHOW: "Did not take place",
};
const VISIT_TONE: Record<string, "intel" | "default" | "success" | "warning"> = {
  REQUESTED: "warning",
  CONFIRMED: "success",
  COMPLETED: "success",
  DISPUTED: "warning",
};

export const dynamic = "force-dynamic";
export const metadata = { title: "Property — PropLink UK", robots: { index: false } };

const KIND_LABEL: Record<string, string> = {
  OWNERSHIP_DOCUMENT: "Ownership document",
  PHOTO: "Photo",
  DOCUMENT: "Document",
};

/** `StatusPill` tones mapped onto the shared `Badge` tones. */
const BADGE_TONE = {
  neutral: "default",
  accent: "intel",
  success: "success",
  warning: "warning",
  danger: "danger",
} as const;

const PRIMARY_LINK =
  "inline-flex items-center rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-strong";

/**
 * One of the Landlord's own listings (Phase 2 Task 1, ADR-034), split into
 * tabs (ADR-080): Overview · Property details · Photos & documents. Loaded by
 * owner and ID; anyone else gets "not found".
 */
export default async function LandlordListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { user } = await requirePageRole("LANDLORD");
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const listing = await getOwnListing(user.authUserId, id);
  if (!listing) notFound();

  const editable = EDITABLE.includes(listing.status);
  const missing = missingForSubmission(listing, listing.files);
  const fileRows = await db.uploadedFile.findMany({
    where: { id: { in: listing.files.map((f) => f.fileId) } },
    select: { id: true, originalName: true },
  });
  const names = new Map(fileRows.map((f) => [f.id, f.originalName]));
  const files = await Promise.all(
    listing.files.map(async (file) => {
      const actor = { profileId: user.authUserId, role: user.role };
      const [link, preview] = await Promise.all([
        createDownloadLink(actor, file.fileId),
        // Photos get a second, inline link for the thumbnail. The pipeline only
        // honours "inline" for files it verified as images; anything else stays
        // an attachment, so a bad file never renders.
        file.kind === "PHOTO"
          ? createDownloadLink(actor, file.fileId, { inline: true })
          : Promise.resolve(null),
      ]);
      return {
        ...file,
        name: names.get(file.fileId) ?? "File",
        url: link.ok ? link.url : null,
        previewUrl: preview?.ok ? preview.url : null,
      };
    }),
  );
  const awaitingConfirmation =
    listing.status === LandlordListingStatus.AWAITING_LANDLORD_CONFIRMATION;
  const rejected = listing.status === LandlordListingStatus.REJECTED;
  const approved = listing.status === LandlordListingStatus.APPROVED;
  const path = `/landlord/listings/${listing.id}`;
  const proposalsHref = `${path}/proposals`;

  const address = [listing.addressLine1, listing.city, listing.postcode]
    .filter(Boolean)
    .join(", ");
  const kindLabel = listing.propertyKind
    ? listing.propertyKind === "LAND"
      ? "Development land"
      : "Property"
    : null;
  const outcomeLabel = listing.desiredOutcome
    ? listing.desiredOutcome === "DEVELOPMENT_JV"
      ? "Development joint venture"
      : "Refurbishment"
    : null;
  const details = [
    { label: "Address", value: address },
    { label: "Property or land", value: kindLabel },
    { label: "Type", value: listing.propertyType },
    {
      label: "Land area",
      value: listing.landAreaSqm
        ? `${listing.landAreaSqm.toLocaleString("en-GB")} m²`
        : null,
    },
    {
      label: "What needs doing",
      value:
        [...listing.conditionTags.map(conditionTagLabel), listing.conditionNote]
          .filter(Boolean)
          .join("; ") || null,
    },
    { label: "Desired outcome", value: outcomeLabel },
    { label: "Description", value: listing.description, wide: true },
    { label: "Known defects", value: listing.defects },
    { label: "Work required", value: listing.requiredWork },
  ];
  const canDelete =
    listing.status === LandlordListingStatus.DRAFT &&
    listing.createdBy === user.authUserId &&
    !listing.submittedAt;
  const canWithdraw = WITHDRAWABLE.includes(listing.status);
  const photoCount = files.filter((file) => file.kind === "PHOTO").length;

  const tabs: DetailTab[] = [
    {
      key: "overview",
      label: "Overview",
      attention: awaitingConfirmation || rejected,
    },
    { key: "details", label: "Property details" },
    { key: "files", label: "Photos & documents", count: files.length },
  ];
  // ADR-084: agents ask to visit once the listing is approved.
  const visits =
    (await listVisitsForOwner(
      {
        profileId: user.authUserId,
        legacyUserId: user.id,
        role: user.role,
        kycStatus: user.kycStatus,
      },
      listing.id,
    )) ?? [];
  const visitRequests = visits.filter((visit) => visit.status === "REQUESTED").length;
  if (visits.length > 0 || approved) {
    tabs.push({
      key: "visits",
      label: "Visits",
      count: visits.length,
      attention: visitRequests > 0,
    });
  }
  // ADR-085: each agent's latest submitted report, valuation included.
  const reports =
    (await listReportsForOwner(
      {
        profileId: user.authUserId,
        legacyUserId: user.id,
        role: user.role,
        kycStatus: user.kycStatus,
      },
      listing.id,
    )) ?? [];
  if (reports.length > 0) {
    tabs.push({ key: "reports", label: "Agent reports", count: reports.length });
  }
  // ADR-093: asking price, the agent's proposed price, the agreement and any gap alert.
  const price = await priceViewForOwner(
    {
      profileId: user.authUserId,
      legacyUserId: user.id,
      role: user.role,
      kycStatus: user.kycStatus,
    },
    listing.id,
  );
  const pricePending =
    !!price?.proposal && price.proposal.missing.length === 0 && !price.agreement?.current;
  const ricsPending = !!price?.gap && price.gap.ricsResponse === null;
  if (price) {
    tabs.push({
      key: "price",
      label: "Price",
      attention: pricePending || ricsPending || price.askingPriceGBP === null,
    });
  }
  const tab = pickTab(query.tab, tabs);
  const now = new Date();

  return (
    <div>
      <DetailHeader
        back={{ href: "/landlord/listings", label: "My properties" }}
        eyebrow={kindLabel ?? "Your property"}
        title={listing.title}
        badges={
          <Badge
            tone={BADGE_TONE[STATUS_TONE[listing.status]]}
            data-testid="listing-status"
          >
            {STATUS_LABEL[listing.status]}
          </Badge>
        }
        subtitle={address || undefined}
        actions={
          approved ? (
            <Link href={proposalsHref} className={PRIMARY_LINK}>
              Compare proposals
            </Link>
          ) : editable && tab !== "overview" ? (
            <Link href={path} scroll={false} className={PRIMARY_LINK}>
              {awaitingConfirmation ? "Confirm and submit" : "Submit for review"}
            </Link>
          ) : null
        }
      />

      <KeyFacts
        items={[
          { label: "Status", value: STATUS_LABEL[listing.status] },
          { label: "Desired outcome", value: outcomeLabel ?? "Not set" },
          { label: "Type", value: listing.propertyType ?? kindLabel ?? "Not set" },
          {
            label: "Photos & documents",
            value: files.length,
            hint: `${photoCount} photo${photoCount === 1 ? "" : "s"}`,
          },
          {
            label: "Submitted",
            value: listing.submittedAt ? formatDate(listing.submittedAt) : "Not yet",
          },
        ]}
      />

      <DetailTabs basePath={path} tabs={tabs} current={tab} label="Property sections" />

      {tab === "overview" && (
        <TabBody>
          {awaitingConfirmation && (
            <Notice
              tone="warning"
              icon={<PenIcon />}
              title="PropLink prepared this listing for you"
            >
              Check every detail, add your ownership documents, then confirm to send it
              for review.
            </Notice>
          )}
          {rejected && listing.rejectionReason && (
            <Notice tone="danger" icon={<AlertIcon />} title="PropLink asked for changes">
              {listing.rejectionReason}
            </Notice>
          )}
          {listing.status === LandlordListingStatus.SUBMITTED && (
            <Notice tone="accent" icon={<ClockIcon />} title="In PropLink review">
              Submitted {formatDate(listing.submittedAt)}. PropLink usually reviews
              listings within 30–60 minutes; we&apos;ll notify you.
            </Notice>
          )}
          {approved && (
            <Notice tone="success" icon={<CheckIcon />} title="Approved">
              Verified agents can now see this listing and send you proposals. It stays
              private: never public, never in search.{" "}
              <Link
                href={proposalsHref}
                className="font-semibold text-accent underline underline-offset-4 hover:text-accent-strong"
              >
                Compare proposals
              </Link>
            </Notice>
          )}

          <DetailColumns
            main={
              <>
                {editable && (
                  <Panel
                    title={
                      awaitingConfirmation ? "Confirm and submit" : "Submit for review"
                    }
                    description="PropLink checks every listing before verified agents can see it."
                    tone={missing.length > 0 ? "attention" : "default"}
                  >
                    {missing.length > 0 ? (
                      <div className="mb-5 text-sm">
                        <p className="font-semibold text-primary">
                          Still needed before you can submit:
                        </p>
                        <ul
                          className="mt-3 space-y-2 text-body"
                          data-testid="missing-list"
                        >
                          {missing.map((item) => (
                            <li key={item} className="flex items-start gap-2.5">
                              <span
                                aria-hidden
                                className="mt-1 h-3 w-3 shrink-0 rounded-full border-2 border-accent/50"
                              />
                              {item}
                            </li>
                          ))}
                        </ul>
                        <p className="mt-4 text-muted">
                          Fill these in on the{" "}
                          <Link
                            href={`${path}?tab=details`}
                            scroll={false}
                            className="font-semibold text-accent underline"
                          >
                            Property details
                          </Link>{" "}
                          and{" "}
                          <Link
                            href={`${path}?tab=files`}
                            scroll={false}
                            className="font-semibold text-accent underline"
                          >
                            Photos &amp; documents
                          </Link>{" "}
                          tabs.
                        </p>
                      </div>
                    ) : (
                      <p className="mb-5 flex items-start gap-2.5 text-sm text-body">
                        <CheckIcon className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                        Everything&apos;s in place. PropLink will review it, usually
                        within 30–60 minutes, before verified agents can see it.
                      </p>
                    )}
                    {user.kycStatus !== KycStatus.APPROVED && (
                      <p className="mb-5 flex items-start gap-2.5 text-sm text-warning">
                        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
                        You&apos;ll need to finish your identity check on your{" "}
                        <Link href="/landlord" className="font-semibold underline">
                          dashboard
                        </Link>{" "}
                        before submitting.
                      </p>
                    )}
                    <SubmitListing
                      id={listing.id}
                      label={
                        awaitingConfirmation ? "Confirm and submit" : "Submit for review"
                      }
                    />
                  </Panel>
                )}
                <Panel
                  title="At a glance"
                  action={
                    <Link
                      href={`${path}?tab=details`}
                      scroll={false}
                      className="text-sm font-semibold text-accent hover:text-accent-strong"
                    >
                      {editable ? "Edit details" : "All details"}
                    </Link>
                  }
                >
                  <FactList items={details.slice(0, 5)} />
                </Panel>
              </>
            }
            side={
              <>
                <Panel
                  title="Agent proposals"
                  description={
                    approved
                      ? "Compare agents side by side and choose one for an exclusive mandate."
                      : "Agents can send proposals once PropLink approves your listing."
                  }
                >
                  {approved ? (
                    <Link href={proposalsHref} className={PRIMARY_LINK}>
                      Compare proposals
                    </Link>
                  ) : null}
                </Panel>
                {(canWithdraw || canDelete) && (
                  <Panel title="Manage this listing" tone="muted">
                    <div className="flex flex-wrap gap-4">
                      {canWithdraw && (
                        <ConfirmAction
                          id={listing.id}
                          title={listing.title}
                          action="withdraw"
                        />
                      )}
                      {canDelete && (
                        <ConfirmAction
                          id={listing.id}
                          title={listing.title}
                          action="delete"
                        />
                      )}
                    </div>
                  </Panel>
                )}
              </>
            }
          />
        </TabBody>
      )}

      {tab === "details" && (
        <TabBody>
          {editable ? (
            <ListingFieldsForm
              initial={{
                conditionTags: listing.conditionTags,
                conditionNote: listing.conditionNote ?? "",
                textSource: listing.textSource ?? "",
                id: listing.id,
                title: listing.title,
                addressLine1: listing.addressLine1 ?? "",
                city: listing.city ?? "",
                postcode: listing.postcode ?? "",
                propertyKind: listing.propertyKind ?? "",
                propertyType: listing.propertyType ?? "",
                description: listing.description ?? "",
                defects: listing.defects ?? "",
                requiredWork: listing.requiredWork ?? "",
                landAreaSqm: listing.landAreaSqm ? String(listing.landAreaSqm) : "",
                desiredOutcome: listing.desiredOutcome ?? "",
              }}
            />
          ) : (
            <Panel
              title="Property details"
              description="These can't be changed while PropLink or agents are working with the listing."
            >
              <FactList items={details} />
            </Panel>
          )}
        </TabBody>
      )}

      {tab === "reports" && (
        <TabBody>
          <p className="text-sm text-muted">
            What each agent found on their visit, in their own words. Compare them with
            the agents&apos; proposals. Valuations are private to you.
          </p>
          {reports.map((report) =>
            report.snapshot ? (
              <PropertyReportView
                key={report.id}
                report={{
                  ...report.snapshot,
                  agencyName: report.agentName,
                  submittedAt: report.submittedAt ?? new Date(),
                  version: report.version,
                  photos: report.files.flatMap((file) =>
                    file.kind === "PHOTO" && file.url
                      ? [{ url: file.url, label: file.label }]
                      : [],
                  ),
                  floorPlans: report.files.flatMap((file) =>
                    file.kind === "FLOOR_PLAN" && file.url ? [file.url] : [],
                  ),
                  documents: report.files.flatMap((file) =>
                    (file.kind === "EPC_CERTIFICATE" || file.kind === "DOCUMENT") &&
                    file.url
                      ? [{ url: file.url, label: file.label }]
                      : [],
                  ),
                  illustrations: report.illustrations,
                }}
              />
            ) : null,
          )}
        </TabBody>
      )}

      {tab === "price" && price && (
        <TabBody>
          <Panel
            title="Your asking price"
            description="What you hope to get. Agents competing for your property don't see it, so their valuations stay their own; the agent you choose does."
          >
            {price.canChangeAskingPrice ? (
              <AskingPriceForm
                listingId={listing.id}
                defaultValue={
                  price.askingPriceGBP === null
                    ? ""
                    : String(Number(price.askingPriceGBP) / 100)
                }
              />
            ) : (
              <p className="text-sm text-body">
                {price.askingPriceGBP === null
                  ? "Not given."
                  : formatPence(price.askingPriceGBP)}{" "}
                <span className="text-muted">
                  (fixed now that you have agreed a price)
                </span>
              </p>
            )}
          </Panel>

          {price.gap && (
            <Panel
              title="Independent valuation"
              tone={ricsPending ? "attention" : "default"}
              testId="valuation-gap"
            >
              <div className="space-y-3 text-sm text-body">
                <p>
                  An agent valued your property at {formatPence(price.gap.valuationGBP)},{" "}
                  {(price.gap.gapBasisPoints / 100).toLocaleString("en-GB", {
                    maximumFractionDigits: 1,
                  })}
                  % away from your asking price of {formatPence(price.gap.askingPriceGBP)}
                  . PropLink&apos;s team has been told.
                </p>
                {price.gap.ricsResponse === null ? (
                  <>
                    <p>
                      Would you like an independent valuation by a RICS-registered
                      surveyor? We&apos;ll be in touch to arrange it; nothing is paid in
                      PropLink.
                    </p>
                    <RicsOfferForm listingId={listing.id} alertId={price.gap.id} />
                  </>
                ) : (
                  <p className="text-muted">
                    {price.gap.ricsResponse === "WANTED"
                      ? "You asked for an independent valuation. PropLink will contact you."
                      : "You declined an independent valuation."}
                  </p>
                )}
              </div>
            </Panel>
          )}

          <Panel
            title="Agree the price"
            description="Your agent can't publish your property to investors until you agree a price. The agreed price is what investors pay and what you receive."
            tone={pricePending ? "attention" : "default"}
            testId="price-agreement"
          >
            {!price.proposal ? (
              <p className="text-sm text-muted">
                Once you choose an agent and they send their report with a price, you can
                agree it here.
              </p>
            ) : price.agreement?.current ? (
              <p className="text-sm text-body">
                You agreed <strong>{formatPence(price.agreement.priceGBP)}</strong> on{" "}
                {formatLondon(price.agreement.agreedAt)} (report version{" "}
                {price.agreement.reportVersion}).
              </p>
            ) : price.proposal.missing.length > 0 ? (
              <p className="text-sm text-muted">
                Your agent&apos;s report still needs: {price.proposal.missing.join(", ")}.
              </p>
            ) : (
              <div className="space-y-4">
                {price.agreement && (
                  <p className="rounded-2xl border border-warning/30 bg-warning/5 p-3 text-sm text-body">
                    You agreed {formatPence(price.agreement.priceGBP)} earlier, but your
                    agent&apos;s latest report proposes a different price.
                  </p>
                )}
                <dl className="grid gap-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-muted">Agent&apos;s valuation today</dt>
                    <dd className="font-semibold text-primary">
                      {price.proposal.valuationGBP === null
                        ? "—"
                        : formatPence(price.proposal.valuationGBP)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Your asking price</dt>
                    <dd className="font-semibold text-primary">
                      {price.askingPriceGBP === null
                        ? "Not given"
                        : formatPence(price.askingPriceGBP)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Price to agree</dt>
                    <dd className="text-lg font-semibold text-primary">
                      {formatPence(price.proposal.proposedGBP!)}
                    </dd>
                  </div>
                </dl>
                <p className="text-sm text-muted">
                  Read the comparable sales in the agent&apos;s report first. If you
                  don&apos;t agree, message your agent; they can send an updated report.
                </p>
                <AgreePriceForm
                  listingId={listing.id}
                  reportVersion={price.proposal.reportVersion}
                  priceGBP={price.proposal.proposedGBP!.toString()}
                  priceLabel={formatPence(price.proposal.proposedGBP!)}
                />
              </div>
            )}
          </Panel>
        </TabBody>
      )}

      {tab === "visits" && (
        <TabBody>
          <Panel
            title="Agent visits"
            description="Agents visit before they send a proposal. Accepting a visit shares the full address with that agent only; times are UK time."
            tone={visitRequests > 0 ? "attention" : "default"}
          >
            {visits.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-line bg-surface/60 px-5 py-6 text-center text-sm text-muted">
                No visit requests yet.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {visits.map((visit) => (
                  <li key={visit.id} className="space-y-3 py-5" data-testid="visit-row">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-primary">{visit.agentName}</p>
                      {visit.agentVerified && <Badge tone="success">Verified</Badge>}
                      <Badge tone={VISIT_TONE[visit.status] ?? "default"}>
                        {VISIT_LABEL[visit.status] ?? visit.status}
                      </Badge>
                    </div>
                    {visit.agentMessage && (
                      <p className="text-sm text-body">“{visit.agentMessage}”</p>
                    )}
                    {visit.confirmedSlot && (
                      <p className="text-sm text-body">
                        <span className="font-semibold text-primary">
                          {formatLondon(visit.confirmedSlot)}
                        </span>{" "}
                        (UK time)
                      </p>
                    )}
                    {visit.status === "REQUESTED" && (
                      <RespondToVisit
                        listingId={listing.id}
                        visitId={visit.id}
                        agentName={visit.agentName}
                        slots={visit.proposedSlots
                          .filter((slot) => slot.getTime() > now.getTime())
                          .map((slot) => ({
                            iso: slot.toISOString(),
                            label: formatLondon(slot),
                          }))}
                      />
                    )}
                    {visit.status === "CONFIRMED" && (
                      <VisitFollowUp
                        listingId={listing.id}
                        visitId={visit.id}
                        kind="cancel"
                      />
                    )}
                    {visit.status === "COMPLETED" &&
                      visit.disputeUntil &&
                      visit.disputeUntil.getTime() > now.getTime() && (
                        <div className="space-y-2">
                          <p className="text-sm text-muted">
                            The agent marked this visit as done. If it didn&apos;t happen,
                            tell PropLink by {formatLondon(visit.disputeUntil)}.
                          </p>
                          <VisitFollowUp
                            listingId={listing.id}
                            visitId={visit.id}
                            kind="dispute"
                          />
                        </div>
                      )}
                    {visit.status === "DISPUTED" && (
                      <p className="text-sm text-warning">
                        PropLink is reviewing what you reported.
                      </p>
                    )}
                    {visit.resolution && (
                      <p className="text-sm text-muted">
                        PropLink&apos;s decision: {visit.resolution}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </TabBody>
      )}

      {tab === "files" && (
        <TabBody>
          <Panel
            title="Photos and documents"
            description="Every file is scanned for malware and kept private."
          >
            {files.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-line bg-surface/60 px-5 py-6 text-center text-sm text-muted">
                Nothing attached yet.
              </p>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white">
                {files.map((file) => (
                  <li
                    key={file.fileId}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      {file.previewUrl ? (
                        <a
                          href={file.previewUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open photo ${file.name}`}
                          className="shrink-0 overflow-hidden rounded-xl border border-line bg-surface transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from the private upload pipeline; next/image would cache it. */}
                          <img
                            src={file.previewUrl}
                            alt=""
                            data-testid="listing-photo-preview"
                            className="h-16 w-24 object-cover"
                            width={96}
                            height={64}
                          />
                        </a>
                      ) : (
                        <IconChip>
                          <FileIcon />
                        </IconChip>
                      )}
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-primary">
                          {file.name}
                        </span>
                        <span className="text-xs text-muted">
                          {KIND_LABEL[file.kind]}
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center gap-4">
                      {file.url && (
                        <a
                          href={file.url}
                          className="text-xs font-semibold text-accent hover:text-accent-strong"
                        >
                          Download
                        </a>
                      )}
                      {editable && (
                        <form action={detachFileAction}>
                          <input type="hidden" name="listingId" value={listing.id} />
                          <input type="hidden" name="fileId" value={file.fileId} />
                          <SubmitButton
                            type="submit"
                            className="text-xs font-semibold text-danger hover:underline"
                          >
                            Remove
                          </SubmitButton>
                        </form>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {editable && (
            <Panel title="Add files">
              <FileUploader listingId={listing.id} />
            </Panel>
          )}
        </TabBody>
      )}
    </div>
  );
}

const NOTICE_TONE = {
  accent: "border-accent/25 bg-pale/70",
  success: "border-success/30 bg-success/5",
  warning: "border-warning/30 bg-warning/5",
  danger: "border-danger/30 bg-danger/5",
} as const;

function Notice({
  tone,
  icon,
  title,
  children,
}: {
  tone: keyof typeof NOTICE_TONE;
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className={`flex items-start gap-3 rounded-2xl border p-5 sm:p-6 ${NOTICE_TONE[tone]}`}
    >
      <IconChip tone={tone}>{icon}</IconChip>
      <div>
        <p className="font-semibold text-primary">{title}</p>
        <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-body">
          {children}
        </p>
      </div>
    </div>
  );
}
