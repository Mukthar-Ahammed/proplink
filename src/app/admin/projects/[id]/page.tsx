import Link from "next/link";
import { notFound } from "next/navigation";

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
import { ActionButton } from "@/components/projects/ActionButton";
import {
  adminAgreementAction,
  voidAgreementAction,
} from "@/components/projects/agreementActions";
import { AgreementList } from "@/components/projects/AgreementList";
import { DecisionPanel } from "@/components/projects/DecisionPanel";
import { day } from "@/components/projects/format";
import { LedgerPanel } from "@/components/projects/LedgerPanel";
import { PledgeTable } from "@/components/projects/PledgeTable";
import { ProjectSummary } from "@/components/projects/ProjectSummary";
import { RelistPanel } from "@/components/projects/RelistPanel";
import { WorksPanel } from "@/components/projects/WorksPanel";
import { Badge } from "@/components/ui/badge";
import { requireAdminPagePermission } from "@/lib/authz";
import { listAgreements } from "@/services/projects/agreements";
import { formatPence, statusLabel } from "@/services/projects/common";
import { isShortfall, listDecisions } from "@/services/projects/decisions";
import { listProjectPledges } from "@/services/projects/pledges";
import { getManagedProject } from "@/services/projects/projects";
import { retailListingFor } from "@/services/projects/relist";
import { ledgerView, settlementPlan } from "@/services/projects/settlement";
import { approvedFirms } from "@/services/projects/solicitorFirms";
import { solicitorChoiceView } from "@/services/projects/solicitorSelection";
import { solicitorFeesView } from "@/services/solicitorFees/fees";
import { SolicitorFeesPanel } from "@/components/projects/SolicitorFeesPanel";
import { listProjectSolicitors } from "@/services/projects/solicitors";
import { openFirmNomination } from "@/services/projects/solicitorNominations";
import { worksView } from "@/services/projects/works";

import { solicitorAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Investor project", robots: { index: false } };

const LIVE_PLEDGE = new Set(["PLEDGED", "BINDING"]);
const INPUT = "rounded-lg border border-line px-2 py-1 text-sm";

/**
 * One project for Admin (Phase 4), in tabs (ADR-080): Overview · Pledges ·
 * Solicitor · Agreements · Works & sale · Decisions.
 */
export default async function AdminProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const session = await requireAdminPagePermission("PROJECT_OVERSIGHT");
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const admin = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const project = await getManagedProject(admin, id);
  if (!project) notFound();
  const [
    pledgeList,
    solicitors,
    agreementList,
    works,
    decisions,
    retail,
    ledger,
    plan,
    firms,
    choiceView,
    nomination,
    fees,
  ] = await Promise.all([
    listProjectPledges(admin, project.id),
    listProjectSolicitors(project.id),
    listAgreements(admin, project.id),
    worksView(admin, project.id),
    listDecisions(project.id),
    retailListingFor(project.id),
    ledgerView(admin, project.id),
    settlementPlan(project.id),
    approvedFirms(),
    solicitorChoiceView(admin, id),
    openFirmNomination(project.id),
    solicitorFeesView(admin, project.id),
  ]);
  const pledges = pledgeList ?? [];
  const agreements = agreementList ?? [];
  const sellable = ["COMPLETED", "LISTED_FOR_SALE", "SOLD"].includes(project.status);
  const closable = ["PUBLISHED", "OPEN_FOR_INVESTMENT", "FUNDED"].includes(
    project.status,
  );
  const shortfall = isShortfall(project);
  const statementParties = [
    ...new Map(
      (ledger?.entries ?? []).map((entry) => [
        entry.partyId,
        { id: entry.partyId, name: entry.party },
      ]),
    ).values(),
  ];
  const path = `/admin/projects/${project.id}`;
  const current = solicitors.find(
    (row) => row.status === "INVITED" || row.status === "ACTIVE",
  );
  const livePledges = pledges.filter((pledge) => LIVE_PLEDGE.has(pledge.status));
  const pledged = livePledges.reduce((sum, pledge) => sum + pledge.amountGBP, BigInt(0));
  const percent =
    project.capitalRequiredGBP > BigInt(0)
      ? Number((pledged * BigInt(1000)) / project.capitalRequiredGBP) / 10
      : 0;
  const latestVersion = Math.max(0, ...agreements.map((a) => a.version));
  const awaitingSignature = agreements.filter((a) => a.status === "SENT").length;

  const tabs: DetailTab[] = [
    { key: "overview", label: "Overview", attention: shortfall && closable },
    { key: "pledges", label: "Pledges", count: livePledges.length },
    { key: "solicitor", label: "Solicitor", attention: !current },
    { key: "agreements", label: "Agreements", count: agreements.length },
  ];
  if (works || sellable || ledger) tabs.push({ key: "sale", label: "Works & sale" });
  tabs.push({
    key: "decisions",
    label: "Decisions",
    count: decisions.length,
    attention: shortfall && closable,
  });
  const tab = pickTab(query.tab, tabs);

  return (
    <div className="max-w-6xl">
      <h1 className="sr-only">Investor project</h1>
      <DetailHeader
        back={{ href: "/admin/projects", label: "All projects" }}
        eyebrow="Investor project"
        title={project.title}
        badges={
          <>
            <Badge tone={closable ? "success" : "default"} data-testid="project-status">
              {statusLabel(project.status)}
            </Badge>
            {project.lead ? (
              <Badge tone="intel">Lead: {project.lead.name ?? "confirmed"}</Badge>
            ) : (
              <Badge tone="warning">No Lead yet</Badge>
            )}
            {current ? null : <Badge tone="warning">No Solicitor</Badge>}
            {shortfall && closable ? (
              <Badge tone="danger">Deadline passed, not funded</Badge>
            ) : null}
          </>
        }
        subtitle={
          <>
            Agent {project.agent.name ?? "—"} · source listing &ldquo;
            {project.listing.title}&rdquo; · published {day(project.publishedAt)}
          </>
        }
      />

      <KeyFacts
        items={[
          { label: "Capital required", value: formatPence(project.capitalRequiredGBP) },
          {
            label: "Pledged so far",
            value: `${percent}%`,
            hint: `${formatPence(pledged)} · ${livePledges.length} pledge${livePledges.length === 1 ? "" : "s"}`,
          },
          { label: "Minimum pledge", value: formatPence(project.minimumPledgeGBP) },
          { label: "Funding deadline", value: day(project.fundingDeadline) },
          {
            label: "Agreements",
            value: agreements.length,
            hint: awaitingSignature
              ? `${awaitingSignature} awaiting signatures`
              : undefined,
          },
        ]}
      />

      <DetailTabs basePath={path} tabs={tabs} current={tab} label="Project sections" />

      {tab === "overview" && (
        <TabBody>
          <DetailColumns
            main={
              <Panel title="Project terms">
                <ProjectSummary project={project} showExpected />
              </Panel>
            }
            side={
              <>
                {shortfall && closable && (
                  <Panel
                    title="Funding shortfall"
                    tone="attention"
                    description="The funding deadline has passed without full funding. Record a decision."
                  >
                    <Link
                      href={`${path}?tab=decisions`}
                      scroll={false}
                      className="text-sm font-semibold text-accent underline"
                    >
                      Go to Decisions →
                    </Link>
                  </Panel>
                )}
                <Panel title="Lead Investor">
                  <p className="text-sm text-body">
                    {project.lead
                      ? `${project.lead.name ?? "Lead Investor"} (confirmed ${day(project.leadConfirmedAt)})`
                      : "Not confirmed yet."}
                  </p>
                  {project.nominations.length > 0 && (
                    <ul className="mt-3 divide-y divide-line text-sm">
                      {project.nominations.map((nomination) => (
                        <li key={nomination.id} className="py-2">
                          <span className="text-body">
                            {nomination.investor.name ?? "Investor"}
                          </span>{" "}
                          <Badge>{nomination.status}</Badge>
                          <span className="mt-0.5 block text-xs text-muted">
                            {day(nomination.nominatedAt)}
                            {nomination.reason ? ` · ${nomination.reason}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Panel>
                <Panel title="People">
                  <FactList
                    columns={2}
                    items={[
                      { label: "Agent", value: project.agent.name ?? "—" },
                      {
                        label: "Solicitor",
                        value: current ? `${current.name} (${current.firm})` : "None",
                      },
                    ]}
                  />
                </Panel>
              </>
            }
          />
        </TabBody>
      )}

      {tab === "pledges" && (
        <TabBody>
          <Panel
            title="Pledges"
            description="Expressions of interest until the investor signs the agreement. No money moves through PropLink."
          >
            <PledgeTable pledges={pledges} />
          </Panel>
        </TabBody>
      )}

      {tab === "solicitor" && (
        <TabBody>
          <Panel
            title="Project Solicitor"
            tone={current ? "default" : "attention"}
            description="One Solicitor per project, from a firm approved on the Solicitor panel. A new Solicitor gets an invitation link; a Solicitor who already has an account accepts in the app. Either expires after 7 days; MFA is required. Close the appointment when the project completes: it ends access to this project only."
          >
            {choiceView?.selection && (
              <div
                className="mb-4 space-y-1 rounded-lg border border-line bg-surface p-3 text-sm"
                data-testid="admin-solicitor-choice"
              >
                <p className="font-semibold text-primary">
                  Lead Investor&apos;s choice: {choiceView.selection.firm.name}
                  {choiceView.selection.firm.sraNumber
                    ? ` (SRA ${choiceView.selection.firm.sraNumber})`
                    : ""}{" "}
                  · {choiceView.selection.status.toLowerCase()}
                </p>
                <p className="text-body">
                  Lead&apos;s declaration:{" "}
                  {choiceView.selection.leadHasLink
                    ? `link: ${choiceView.selection.leadLinkNote}`
                    : "no link"}
                  {choiceView.selection.note
                    ? ` · note: ${choiceView.selection.note}`
                    : ""}
                </p>
                <p
                  className={
                    choiceView.selection.agentResponse === "CONFLICT"
                      ? "text-danger"
                      : "text-body"
                  }
                >
                  Agent:{" "}
                  {choiceView.selection.agentResponse === "CONFLICT"
                    ? `raised a conflict: ${choiceView.selection.agentNote}`
                    : choiceView.selection.agentResponse === "NO_LINK"
                      ? "no link to the firm"
                      : "not answered yet"}
                </p>
                {choiceView.selection.decisionNote && (
                  <p className="text-body">
                    Decision: {choiceView.selection.decisionNote}
                  </p>
                )}
                {choiceView.selection.status === "PROPOSED" && (
                  <div className="pt-2">
                    <ActionButton
                      action={solicitorAction}
                      hidden={{
                        intent: "reject-choice",
                        selectionId: choiceView.selection.id,
                        projectId: project.id,
                      }}
                      label="Turn down this choice"
                      tone="danger"
                    >
                      <input
                        name="reason"
                        required
                        placeholder="Reason, shown to the Lead Investor"
                        className={`w-80 ${INPUT}`}
                      />
                    </ActionButton>
                  </div>
                )}
              </div>
            )}
            {choiceView?.appointment?.feeQuote && (
              <p className="mb-3 text-sm text-body">
                Fee quote: {choiceView.appointment.feeQuote}
                {choiceView.appointment.feeQuoteNote
                  ? ` (${choiceView.appointment.feeQuoteNote})`
                  : ""}
              </p>
            )}
            {fees && (
              <div className="mb-4">
                <SolicitorFeesPanel view={fees} projectId={project.id} path={path} />
              </div>
            )}
            {solicitors.length === 0 ? (
              <p className="text-sm text-muted">No Solicitor invited yet.</p>
            ) : null}
            <ul className="space-y-2 text-sm" data-testid="project-solicitors">
              {solicitors.map((row) => (
                <li key={row.id} className="rounded-lg border border-line bg-white p-3">
                  <p className="text-body">
                    {row.name} ({row.firm}) · {row.email} ·{" "}
                    {row.expired ? "INVITATION EXPIRED" : row.status}
                    {row.status === "INVITED" && row.instruction
                      ? " (existing account: accepts in the app)"
                      : ""}
                    {row.acceptedAt ? ` · accepted ${day(row.acceptedAt)}` : ""}
                    {row.endedReason ? ` · ${row.endedReason}` : ""}
                  </p>
                  {(row.status === "INVITED" || row.status === "ACTIVE") && (
                    <div className="mt-2 flex flex-wrap gap-4">
                      {row.status === "INVITED" && (
                        <ActionButton
                          action={solicitorAction}
                          hidden={{
                            intent: "resend",
                            solicitorId: row.id,
                            projectId: project.id,
                          }}
                          label="Re-send invitation"
                          tone="secondary"
                        />
                      )}
                      <ActionButton
                        action={solicitorAction}
                        hidden={{
                          intent: "end",
                          solicitorId: row.id,
                          projectId: project.id,
                        }}
                        label={
                          row.status === "INVITED" ? "Revoke invitation" : "Close account"
                        }
                        tone="danger"
                      >
                        <input
                          name="reason"
                          required
                          placeholder="Reason (e.g. project completed)"
                          className={`w-64 ${INPUT}`}
                        />
                      </ActionButton>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {!current && firms.length === 0 && (
              <p className="mt-4 text-sm text-muted" data-testid="no-approved-firms">
                No approved firms yet.{" "}
                <Link href="/admin/solicitors" className="text-accent underline">
                  Add and check a firm on the Solicitor panel
                </Link>{" "}
                first.
              </p>
            )}
            {!current && nomination && (
              <div
                className="mt-4 max-w-xl space-y-3 rounded-lg border border-line bg-surface p-3 text-sm"
                data-testid="admin-firm-nomination"
              >
                <p className="font-semibold text-primary">
                  Waiting for {nomination.firm.name} to name its Solicitor
                  {nomination.expired ? " · link expired" : ""}
                </p>
                <p className="text-body">
                  Link sent to {nomination.sentTo} on{" "}
                  {nomination.requestedAt.toLocaleDateString("en-GB")}; it expires{" "}
                  {nomination.expiresAt.toLocaleDateString("en-GB")}. When the firm
                  answers, the Solicitor gets their invitation and appears above.
                </p>
                <div className="flex flex-wrap gap-3">
                  <ActionButton
                    action={solicitorAction}
                    hidden={{
                      intent: "reask-firm",
                      nominationId: nomination.id,
                      projectId: project.id,
                    }}
                    label="Re-send to the firm"
                    tone="secondary"
                  />
                  <ActionButton
                    action={solicitorAction}
                    hidden={{
                      intent: "withdraw-firm",
                      nominationId: nomination.id,
                      projectId: project.id,
                    }}
                    label="Withdraw request"
                    tone="danger"
                  >
                    <input
                      name="reason"
                      required
                      placeholder="Reason (audited)"
                      className={`w-56 ${INPUT}`}
                    />
                  </ActionButton>
                </div>
              </div>
            )}
            {!current && !nomination && firms.length > 0 && (
              <div className="mt-4 max-w-xl space-y-4">
                <ActionButton
                  action={solicitorAction}
                  hidden={{ intent: "ask-firm", projectId: project.id }}
                  label="Appoint firm and ask it to name the Solicitor"
                >
                  <p className="text-sm text-muted">
                    {choiceView?.selection?.status === "PROPOSED" &&
                    choiceView.selection.agentResponse !== "CONFLICT"
                      ? `Appoint the Lead Investor's choice (${choiceView.selection.firm.name}). Another firm needs a reason below.`
                      : "There is no Lead Investor choice to appoint from (or the agent raised a conflict). Give a reason below to appoint directly."}{" "}
                    The firm&apos;s contact email gets a link to name the solicitor who
                    will act; that solicitor then gets their own invitation.
                  </p>
                  <select
                    name="firmId"
                    required
                    defaultValue={
                      choiceView?.selection?.status === "PROPOSED"
                        ? choiceView.selection.firm.id
                        : ""
                    }
                    aria-label="Firm to appoint"
                    className={`w-full ${INPUT}`}
                  >
                    <option value="" disabled>
                      Approved firm
                    </option>
                    {firms.map((firm) => (
                      <option key={firm.id} value={firm.id}>
                        {firm.name} (SRA {firm.sraNumber})
                      </option>
                    ))}
                  </select>
                  <input
                    name="overrideReason"
                    maxLength={500}
                    placeholder="Reason to appoint without the Lead Investor's choice (audited)"
                    aria-label="Reason to appoint the firm directly"
                    className={`w-full ${INPUT}`}
                  />
                </ActionButton>
                <details className="rounded-lg border border-line p-3">
                  <summary className="cursor-pointer text-sm font-semibold text-primary">
                    Already know who will act? Invite a named Solicitor
                  </summary>
                  <div className="mt-3">
                    <ActionButton
                      action={solicitorAction}
                      hidden={{ intent: "invite", projectId: project.id }}
                      label="Invite the Solicitor"
                    >
                      <p className="text-sm text-muted">
                        {choiceView?.selection?.status === "PROPOSED" &&
                        choiceView.selection.agentResponse !== "CONFLICT"
                          ? `Appoint from the Lead Investor's choice (${choiceView.selection.firm.name}). Another firm needs a reason below.`
                          : "There is no Lead Investor choice to appoint from (or the agent raised a conflict). Give a reason below to appoint directly."}
                      </p>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <input
                          name="name"
                          required
                          placeholder="Solicitor's name"
                          className={INPUT}
                        />
                        <select
                          name="firmId"
                          required
                          defaultValue={
                            choiceView?.selection?.status === "PROPOSED"
                              ? choiceView.selection.firm.id
                              : ""
                          }
                          aria-label="Approved firm"
                          className={INPUT}
                        >
                          <option value="" disabled>
                            Approved firm
                          </option>
                          {firms.map((firm) => (
                            <option key={firm.id} value={firm.id}>
                              {firm.name} (SRA {firm.sraNumber})
                            </option>
                          ))}
                        </select>
                        <input
                          name="email"
                          type="email"
                          required
                          placeholder="Solicitor's work email"
                          className={INPUT}
                        />
                      </div>
                      <input
                        name="overrideReason"
                        maxLength={500}
                        placeholder="Reason to appoint without the Lead Investor's choice (audited)"
                        aria-label="Reason to appoint directly"
                        className={`w-full ${INPUT}`}
                      />
                    </ActionButton>
                  </div>
                </details>
              </div>
            )}
          </Panel>
        </TabBody>
      )}

      {tab === "agreements" && (
        <TabBody>
          <Panel
            title="Agreements"
            description="Re-send signing links, void an agreement, or re-issue a fresh one."
          >
            <AgreementList
              agreements={agreements}
              renderActions={(agreement) =>
                agreement.status === "SENT" ? (
                  <div className="flex flex-wrap gap-3">
                    {agreement.parties
                      .filter((party) => party.signerStatus === "PENDING")
                      .map((party) => (
                        <ActionButton
                          key={party.profileId}
                          action={adminAgreementAction}
                          hidden={{
                            intent: "resend",
                            agreementId: agreement.id,
                            profileId: party.profileId,
                            path,
                          }}
                          label={`Re-send link to ${party.name}`}
                          tone="secondary"
                        />
                      ))}
                    <ActionButton
                      action={voidAgreementAction}
                      hidden={{ agreementId: agreement.id, path }}
                      label="Void"
                      tone="danger"
                    >
                      <input
                        name="reason"
                        required
                        placeholder="Reason"
                        className={`w-56 ${INPUT}`}
                      />
                    </ActionButton>
                  </div>
                ) : ["EXPIRED", "DECLINED", "VOIDED"].includes(agreement.status) &&
                  agreement.version === latestVersion ? (
                  <ActionButton
                    action={adminAgreementAction}
                    hidden={{ intent: "reissue", agreementId: agreement.id, path }}
                    label="Re-issue and send fresh"
                  />
                ) : null
              }
            />
          </Panel>
        </TabBody>
      )}

      {tab === "sale" && (
        <TabBody>
          {works && (
            <Panel title="Works, costs and funds">
              <WorksPanel
                view={works}
                projectId={project.id}
                projectStatus={project.status}
                path={path}
              />
            </Panel>
          )}
          {sellable && (
            <Panel
              title="Retail sale"
              description="Normally the project's Agent lists it. Listing here acts on their behalf (their agency, audited) and still goes to listing review."
            >
              <RelistPanel projectId={project.id} path={path} listing={retail} />
            </Panel>
          )}
          {ledger && (
            <Panel title="Sale, ledger and corrections">
              <LedgerPanel
                view={ledger}
                plan={plan}
                projectId={project.id}
                projectStatus={project.status}
                path={path}
                parties={statementParties}
              />
            </Panel>
          )}
        </TabBody>
      )}

      {tab === "decisions" && (
        <TabBody>
          <Panel
            title="Project decisions"
            tone={shortfall && closable ? "attention" : "default"}
            description="Extend, close or change a project. Every decision is recorded."
          >
            <DecisionPanel
              projectId={project.id}
              path={path}
              shortfall={shortfall}
              canDecide={closable}
              decisions={decisions}
            />
          </Panel>
        </TabBody>
      )}
    </div>
  );
}
