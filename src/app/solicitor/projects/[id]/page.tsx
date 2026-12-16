import { notFound } from "next/navigation";

import { isVerified, PersonName } from "@/components/profiles/PersonName";
import { PortalSection } from "@/components/portal/PortalShell";
import { ActionButton } from "@/components/projects/ActionButton";
import {
  sendAgreementAction,
  setSharesAction,
  voidAgreementAction,
} from "@/components/projects/agreementActions";
import { AgreementList } from "@/components/projects/AgreementList";
import { WorksPanel } from "@/components/projects/WorksPanel";
import { LedgerPanel } from "@/components/projects/LedgerPanel";
import { ledgerView, settlementPlan } from "@/services/projects/settlement";
import { worksView } from "@/services/projects/works";
import { PledgeTable } from "@/components/projects/PledgeTable";
import { SolicitorFeesPanel } from "@/components/projects/SolicitorFeesPanel";
import { PrepareAgreementForm } from "@/components/projects/PrepareAgreementForm";
import {
  AgreementDraftPanel,
  DRAFT_KIND_LABEL,
} from "@/components/projects/AgreementDraftPanel";
import { agreementDraftsForProject } from "@/services/agreementDrafts/drafts";
import { ProjectSummary } from "@/components/projects/ProjectSummary";
import { ClientAccountPanel } from "@/components/projects/ClientAccountPanel";
import { clientAccountView, clientPayees } from "@/services/projects/clientAccount";
import { Role } from "@/generated/prisma/enums";
import { requirePageRole } from "@/lib/authz";
import { listAgreements } from "@/services/projects/agreements";
import { listProjectPledges } from "@/services/projects/pledges";
import { getSolicitorProject } from "@/services/projects/solicitors";
import { solicitorFeesView } from "@/services/solicitorFees/fees";
import { solicitorChatParties } from "@/services/chat/threads";
import { solicitorChatAction } from "@/components/projects/solicitorChatActions";

const ROLE_LABEL: Record<string, string> = {
  LANDLORD: "Landlord",
  AGENT: "Agent",
  LEAD: "Lead Investor",
  CO_INVESTOR: "Co-Investor",
  BUYER: "Buyer",
};

export const dynamic = "force-dynamic";
export const metadata = { title: "Solicitor — Project", robots: { index: false } };

/**
 * One of the Solicitor's projects (ADR-047, ADR-086 S2). Not found unless
 * they are (or were) the Solicitor of exactly this project. Once an Admin
 * closes the workspace (Brief §4 step 14) it shows the records only.
 */
const PAYOUT_MESSAGE: Record<string, string> = {
  ready: "Card payments are set up: invoices you send can now be paid by card.",
  pending:
    "Stripe is still checking your firm. Card payments switch on once it has finished; come back later.",
  error: "The card payment set-up could not be opened. Try again shortly.",
};

export default async function SolicitorProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ payouts?: string }>;
}) {
  const session = await requirePageRole(Role.SOLICITOR);
  const solicitor = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const { id } = await params;
  const { payouts } = await searchParams;
  const project = await getSolicitorProject(solicitor, id);
  if (!project) notFound();
  const here = `/solicitor/projects/${project.id}`;
  const pledges = (await listProjectPledges(solicitor, project.id)) ?? [];
  const agreements = (await listAgreements(solicitor, project.id)) ?? [];
  const works = await worksView(solicitor, project.id);
  const [ledger, plan, fees, people, account, payees] = await Promise.all([
    ledgerView(solicitor, project.id),
    settlementPlan(project.id),
    solicitorFeesView(solicitor, project.id),
    // ADR-100: everyone on the project may chat one-to-one with the Solicitor.
    project.readOnly ? Promise.resolve([]) : solicitorChatParties(project.id),
    // ADR-102: funds in and out, and source-of-funds checks.
    clientAccountView(solicitor, project.id),
    clientPayees(project.id),
  ]);
  const statementParties = [
    ...new Map(
      (ledger?.entries ?? []).map((entry) => [
        entry.partyId,
        { id: entry.partyId, name: entry.party },
      ]),
    ).values(),
  ];
  const readOnly = project.readOnly;
  // ADR-101: one agreement of each kind open at a time (the service checks).
  const canPrepare =
    !readOnly &&
    ["FUNDED", "IN_WORKS", "COMPLETED", "LISTED_FOR_SALE"].includes(project.status);
  const drafts = canPrepare ? await agreementDraftsForProject(solicitor, project.id) : [];
  return (
    <>
      <PortalSection title={project.title}>
        {readOnly && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-surface px-3 py-2 text-sm text-body"
            data-testid="solicitor-workspace-closed"
          >
            This workspace is closed. Its records stay here to read and download; nothing
            can be changed.
          </p>
        )}
        <p className="mb-4 text-sm text-muted">
          Agent{" "}
          <PersonName
            name={project.agent.name ?? "—"}
            verified={isVerified(project.agent)}
          />{" "}
          · Lead Investor{" "}
          {project.lead ? (
            <PersonName
              name={project.lead.name ?? "Lead Investor"}
              verified={isVerified(project.lead)}
            />
          ) : (
            "not confirmed yet"
          )}
        </p>
        <ProjectSummary project={project} showExpected />
      </PortalSection>
      {people.length > 0 && (
        <PortalSection title="Chat with the people on this project">
          <ul className="divide-y divide-line" data-testid="solicitor-chat-parties">
            {people.map((person) => (
              <li
                key={person.profileId}
                className="flex flex-wrap items-center gap-3 py-2"
              >
                <span className="text-sm text-body">
                  {person.name ?? "Member"}{" "}
                  <span className="text-muted">· {ROLE_LABEL[person.role]}</span>
                </span>
                <ActionButton
                  action={solicitorChatAction}
                  hidden={{ projectId: project.id, partyId: person.profileId }}
                  label="Message"
                  tone="secondary"
                />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">
            One-to-one only. A new chat opens once PropLink authorises it; it becomes a
            read-only record when the project or your workspace closes.
          </p>
        </PortalSection>
      )}
      <PortalSection title="Parties and pledges">
        <PledgeTable pledges={pledges} />
      </PortalSection>
      {works && (
        <PortalSection title="Funds, works and costs">
          <WorksPanel
            view={works}
            projectId={project.id}
            projectStatus={project.status}
            path={here}
            readOnly={readOnly}
            pledges={pledges
              .filter(
                (pledge) => pledge.status === "PLEDGED" || pledge.status === "BINDING",
              )
              .map((pledge) => ({
                id: pledge.id,
                label: `${pledge.investor.name ?? "Investor"} · ${pledge.share}`,
              }))}
          />
        </PortalSection>
      )}

      {account && (
        <PortalSection title="Client account">
          <ClientAccountPanel
            view={account}
            projectId={project.id}
            path={here}
            payees={payees}
            readOnly={readOnly}
          />
        </PortalSection>
      )}

      {ledger && (
        <PortalSection title="Sale, settlement and ledger">
          <LedgerPanel
            view={ledger}
            plan={plan}
            projectId={project.id}
            projectStatus={project.status}
            path={here}
            parties={statementParties}
            readOnly={readOnly}
          />
        </PortalSection>
      )}

      {fees && (
        <PortalSection title="Fees and payments">
          {payouts && PAYOUT_MESSAGE[payouts] && (
            <p
              role="status"
              className="mb-4 rounded-lg bg-surface px-3 py-2 text-sm text-body"
            >
              {PAYOUT_MESSAGE[payouts]}
            </p>
          )}
          <SolicitorFeesPanel view={fees} projectId={project.id} path={here} />
        </PortalSection>
      )}

      <PortalSection title="Agreements">
        <AgreementList
          agreements={agreements}
          renderActions={(agreement) =>
            readOnly ? null : agreement.status === "DRAFT" ? (
              <div className="space-y-3">
                <ActionButton
                  action={setSharesAction}
                  hidden={{ agreementId: agreement.id, path: here }}
                  label="Save shares"
                  tone="secondary"
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    {agreement.parties.map((party) => (
                      <label key={party.profileId} className="text-sm text-body">
                        {party.name} ({party.partyRole.toLowerCase()}) %
                        <input
                          name={`share:${party.profileId}`}
                          defaultValue={party.share.replace("%", "")}
                          className="ml-2 w-28 rounded-lg border border-line px-2 py-1 text-sm"
                        />
                      </label>
                    ))}
                  </div>
                </ActionButton>
                <div className="flex flex-wrap gap-4">
                  <ActionButton
                    action={sendAgreementAction}
                    hidden={{ agreementId: agreement.id, path: here }}
                    label="Send for signature"
                  />
                  <ActionButton
                    action={voidAgreementAction}
                    hidden={{ agreementId: agreement.id, path: here }}
                    label="Void draft"
                    tone="danger"
                  >
                    <input
                      name="reason"
                      required
                      placeholder="Reason"
                      className="w-56 rounded-lg border border-line px-2 py-1 text-sm"
                    />
                  </ActionButton>
                </div>
              </div>
            ) : agreement.status === "SENT" ? (
              <ActionButton
                action={voidAgreementAction}
                hidden={{ agreementId: agreement.id, path: here }}
                label="Void (stop signing)"
                tone="danger"
              >
                <input
                  name="reason"
                  required
                  placeholder="Reason"
                  className="w-56 rounded-lg border border-line px-2 py-1 text-sm"
                />
              </ActionButton>
            ) : null
          }
        />
        {canPrepare && (
          <div className="mt-6">
            <h3 className="mb-2 text-sm font-semibold text-primary">
              Draft an agreement
            </h3>
            <AgreementDraftPanel
              projectId={project.id}
              path={here}
              drafts={drafts.map((draft) => ({
                id: draft.id,
                kind: draft.kind,
                status: draft.status,
                aiUsed: draft.aiUsed,
                text: draft.text,
                flags: draft.flags,
                problems: draft.problems,
                used: draft.used,
              }))}
            />
          </div>
        )}
        {canPrepare && (
          <div className="mt-6 max-w-2xl">
            <h3 className="mb-2 text-sm font-semibold text-primary">
              Prepare an agreement
            </h3>
            <PrepareAgreementForm
              projectId={project.id}
              path={here}
              isJointVenture={project.mode === "DEVELOPMENT_JV"}
              approvedDrafts={drafts
                .filter((draft) => draft.status === "APPROVED" && !draft.used)
                .map((draft) => ({
                  id: draft.id,
                  kind: draft.kind,
                  label: `Approved draft: ${DRAFT_KIND_LABEL[draft.kind] ?? draft.kind}`,
                }))}
            />
          </div>
        )}
        {!readOnly && !canPrepare && (
          <p className="mt-4 text-sm text-muted">
            Agreements are prepared once the project is fully pledged.
          </p>
        )}
      </PortalSection>
    </>
  );
}
