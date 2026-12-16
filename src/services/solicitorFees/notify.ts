import "server-only";

import { sendSolicitorFeeEmail, type SolicitorFeeNotice } from "@/services/email/mailer";
import { notifyProfile, PROJECT_PATH } from "@/services/projects/common";

/** Where each party opens the project (ADR-087 notices). */
export const paths = {
  investor: PROJECT_PATH.investor,
  solicitor: PROJECT_PATH.solicitor,
};

/** A solicitor fee notice to one person; never throws (notifyProfile logs). */
export async function notifyFee(
  profileId: string | null,
  notice: SolicitorFeeNotice,
  projectId: string,
  projectTitle: string,
  path: (id: string) => string,
): Promise<void> {
  if (!profileId) return;
  await notifyProfile(profileId, "project.solicitor_fees", (to) =>
    sendSolicitorFeeEmail({ to, notice, projectTitle, path: path(projectId) }),
  );
}
