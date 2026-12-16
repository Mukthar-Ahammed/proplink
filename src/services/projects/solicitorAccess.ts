import "server-only";

import { z } from "zod";

import { ProjectSolicitorStatus, Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import type { Actor } from "@/services/projects/common";

/**
 * The Solicitor's scope (ADR-047, ADR-086 Phase S2), kept apart from the
 * invitation service so pledge, agreement and ledger code can check it
 * without loading account provisioning. One login may hold appointments on
 * several projects; access is per project and only while that appointment
 * is ACTIVE. A closed appointment gives read-only sight of the records
 * (`solicitorWorkspace`, read paths only) and no actions; colleagues at the
 * same firm get none.
 */

const ACTIVE_SOLICITOR = (viewer: Actor) => ({
  profileId: viewer.profileId,
  status: ProjectSolicitorStatus.ACTIVE,
  profile: { active: true, role: Role.SOLICITOR },
});

/** True only while the viewer is the ACTIVE Solicitor of exactly this project. */
export async function isProjectSolicitor(
  viewer: Actor,
  projectId: string,
): Promise<boolean> {
  if (viewer.role !== Role.SOLICITOR) return false;
  if (!z.uuid().safeParse(projectId).success) return false;
  const row = await db.projectSolicitor.findFirst({
    where: { ...ACTIVE_SOLICITOR(viewer), projectId },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Brief v3.0 §4 step 14, §2 (ADR-099 notes): the Solicitor's workspace for
 * this project. "ACTIVE" while the appointment is active; "READ_ONLY" once an
 * Admin closed it (records stay readable, nothing can be changed); null for
 * anyone else, revoked invitations included.
 */
export async function solicitorWorkspace(
  viewer: Actor,
  projectId: string,
): Promise<"ACTIVE" | "READ_ONLY" | null> {
  if (viewer.role !== Role.SOLICITOR) return null;
  if (!z.uuid().safeParse(projectId).success) return null;
  const rows = await db.projectSolicitor.findMany({
    where: {
      profileId: viewer.profileId,
      projectId,
      status: { in: [ProjectSolicitorStatus.ACTIVE, ProjectSolicitorStatus.CLOSED] },
      profile: { active: true, role: Role.SOLICITOR },
    },
    select: { status: true },
  });
  if (rows.some((row) => row.status === ProjectSolicitorStatus.ACTIVE)) return "ACTIVE";
  return rows.length > 0 ? "READ_ONLY" : null;
}

/** Every project the viewer is the ACTIVE Solicitor on (empty for anyone else). */
export async function solicitorProjectIds(viewer: Actor): Promise<string[]> {
  if (viewer.role !== Role.SOLICITOR) return [];
  const rows = await db.projectSolicitor.findMany({
    where: ACTIVE_SOLICITOR(viewer),
    select: { projectId: true },
  });
  return rows.map((row) => row.projectId);
}
