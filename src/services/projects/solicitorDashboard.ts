import "server-only";

import {
  AgreementSignerStatus,
  AgreementStatus,
  ChatPairType,
  LedgerCorrectionStatus,
  PledgeState,
  Role,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { clientAccountView } from "@/services/projects/clientAccount";
import type { Actor } from "@/services/projects/common";
import { solicitorProjectIds } from "@/services/projects/solicitorAccess";

/**
 * The Solicitor's dashboard summary (Brief v3.0 §5 Solicitor; V3-4 task 10):
 * for each project they act on, its status, the parties and their KYC
 * status, documents awaiting signature, the client account, correction
 * requests, the settlement stage and unread messages. Invitations to bid and
 * the fee schedule are shown by their own sections.
 */

export type SettlementStage = "NOT_SOLD" | "SALE_RECORDED" | "SALE_CONFIRMED" | "SETTLED";

export async function solicitorDashboard(viewer: Actor) {
  if (viewer.role !== Role.SOLICITOR) return [];
  const projectIds = await solicitorProjectIds(viewer);
  if (projectIds.length === 0) return [];
  const [projects, agreements, corrections, settled, unread] = await Promise.all([
    db.investorProject.findMany({
      where: { id: { in: projectIds } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        title: true,
        status: true,
        agent: { select: { id: true, name: true, kycStatus: true } },
        lead: { select: { id: true, name: true, kycStatus: true } },
        listing: {
          select: { owner: { select: { id: true, name: true, kycStatus: true } } },
        },
        pledges: {
          where: { status: { in: [PledgeState.PLEDGED, PledgeState.BINDING] } },
          select: { investor: { select: { id: true, name: true, kycStatus: true } } },
        },
        sale: { select: { status: true } },
      },
    }),
    db.projectAgreement.findMany({
      where: { projectId: { in: projectIds }, status: AgreementStatus.SENT },
      select: {
        id: true,
        projectId: true,
        title: true,
        kind: true,
        parties: { select: { signerStatus: true } },
      },
    }),
    db.ledgerCorrection.groupBy({
      by: ["projectId"],
      where: { projectId: { in: projectIds }, status: LedgerCorrectionStatus.PROPOSED },
      _count: { _all: true },
    }),
    db.distributionLedgerEntry.groupBy({
      by: ["projectId"],
      where: { projectId: { in: projectIds } },
      _count: { _all: true },
    }),
    db.chatThreadMessage.findMany({
      where: {
        readAt: null,
        senderId: { not: viewer.profileId },
        thread: {
          pairType: ChatPairType.SOLICITOR_PARTY,
          participantA: viewer.profileId,
          contextId: { in: projectIds },
        },
      },
      select: { thread: { select: { contextId: true } } },
    }),
  ]);
  const accounts = await Promise.all(
    projects.map((project) => clientAccountView(viewer, project.id)),
  );
  const correctionsBy = new Map(
    corrections.map((row) => [row.projectId, row._count._all]),
  );
  const settledIds = new Set(settled.map((row) => row.projectId));
  const unreadBy = new Map<string, number>();
  for (const message of unread) {
    const id = message.thread.contextId;
    unreadBy.set(id, (unreadBy.get(id) ?? 0) + 1);
  }

  return projects.map((project, index) => {
    const parties = new Map<string, { name: string; role: string; kycStatus: string }>();
    const add = (
      person: { id: string; name: string | null; kycStatus: string } | null,
      role: string,
    ) => {
      if (person && !parties.has(person.id)) {
        parties.set(person.id, {
          name: person.name ?? "Member",
          role,
          kycStatus: person.kycStatus,
        });
      }
    };
    add(project.listing.owner, "Landlord");
    add(project.agent, "Agent");
    add(project.lead, "Lead Investor");
    for (const pledge of project.pledges) add(pledge.investor, "Co-Investor");
    const account = accounts[index];
    const stage: SettlementStage = settledIds.has(project.id)
      ? "SETTLED"
      : project.sale?.status === "CONFIRMED"
        ? "SALE_CONFIRMED"
        : project.sale
          ? "SALE_RECORDED"
          : "NOT_SOLD";
    return {
      id: project.id,
      title: project.title,
      status: project.status,
      parties: [...parties.values()],
      awaitingSignature: agreements
        .filter((agreement) => agreement.projectId === project.id)
        .map((agreement) => ({
          id: agreement.id,
          title: agreement.title,
          kind: agreement.kind,
          signed: agreement.parties.filter(
            (party) => party.signerStatus === AgreementSignerStatus.SIGNED,
          ).length,
          total: agreement.parties.length,
        })),
      clientAccount: account
        ? {
            heldGBP: account.totals.heldGBP,
            awaitingCheck: account.pledges.filter((row) => row.receivedBeforeCheck)
              .length,
          }
        : null,
      correctionsAwaitingAdmin: correctionsBy.get(project.id) ?? 0,
      settlement: stage,
      unreadMessages: unreadBy.get(project.id) ?? 0,
    };
  });
}

export type SolicitorDashboardRow = Awaited<
  ReturnType<typeof solicitorDashboard>
>[number];
