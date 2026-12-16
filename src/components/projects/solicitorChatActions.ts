"use server";

import { redirect } from "next/navigation";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import { ensureSolicitorThread } from "@/services/chat/threads";

/**
 * Opens (or asks PropLink to open) a one-to-one chat between a project party
 * and the project's Solicitor (ADR-100). The Solicitor names the party; a
 * party always chats with their own project's Solicitor. The service and the
 * database check both sides.
 */
export async function solicitorChatAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const authz = await requireRole(
    Role.LANDLORD,
    Role.AGENT,
    Role.INVESTOR,
    Role.BUYER,
    Role.SOLICITOR,
  );
  if (!authz.ok) return { kind: "error", message: "Sign in to continue" };
  const { user } = authz.session;
  const partyId = String(formData.get("partyId") ?? "");
  const result = await ensureSolicitorThread(
    { profileId: user.authUserId, role: user.role },
    String(formData.get("projectId") ?? ""),
    partyId || undefined,
  );
  if (!result.ok) return { kind: "error", message: result.error };
  redirect(`/messages/${result.threadId}`);
}
