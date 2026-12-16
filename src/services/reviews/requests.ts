import "server-only";

import {
  InvestorProjectStatus,
  PledgeState,
  ProjectSolicitorStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { sendProjectEmail } from "@/services/email/mailer";
import { deliverOnce } from "@/services/notifications/deliveries";

/**
 * ADR-104 (Brief §10): when a project's sale is confirmed, everyone who
 * worked on it is asked for reviews: the Agent, the Lead, Co-Investors with
 * a binding pledge and the project Solicitor. Best effort; the reviews page
 * lists what each can review.
 */
export async function requestProjectReviews(projectId: string): Promise<number> {
  const project = await db.investorProject.findFirst({
    where: { id: projectId, status: InvestorProjectStatus.SOLD },
    select: {
      title: true,
      agentId: true,
      leadInvestorId: true,
      pledges: { where: { status: PledgeState.BINDING }, select: { investorId: true } },
      solicitors: {
        where: {
          status: { in: [ProjectSolicitorStatus.ACTIVE, ProjectSolicitorStatus.CLOSED] },
          profileId: { not: null },
        },
        select: { profileId: true },
      },
    },
  });
  if (!project) return 0;
  const people = new Set<string>([
    project.agentId,
    ...(project.leadInvestorId ? [project.leadInvestorId] : []),
    ...project.pledges.map((row) => row.investorId),
    ...project.solicitors.flatMap((row) => (row.profileId ? [row.profileId] : [])),
  ]);
  for (const profileId of people) {
    // Once per person and project, even if the sale confirmation is retried.
    await deliverOnce({
      profileId,
      eventKey: "project.update",
      dedupeKey: `project:${projectId}:reviews_requested`,
      send: (to) =>
        sendProjectEmail({
          to,
          notice: "review_requested",
          projectTitle: project.title,
          path: "/account/reviews",
        }),
    });
  }
  console.info(
    JSON.stringify({ event: "reviews.requested", projectId, people: people.size }),
  );
  return people.size;
}
