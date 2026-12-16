"use server";

import { revalidatePath } from "next/cache";

import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import type { Actor } from "@/services/projects/common";
import {
  answerSolicitorChoice,
  proposeSolicitorFirm,
  withdrawSolicitorChoice,
} from "@/services/projects/solicitorSelection";

/**
 * Choosing the project Solicitor (ADR-086 S3). Each action resolves the
 * signed-in actor with requireRole (role and MFA checks); the service checks
 * they are this project's Lead Investor or Agent.
 */

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function actor(role: Role): Promise<Actor | null> {
  const authz = await requireRole(role);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

function refresh(formData: FormData) {
  const path = text(formData, "path");
  if (path.startsWith("/") && !path.startsWith("//")) revalidatePath(path);
}

export async function chooseFirmAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const lead = await actor(Role.INVESTOR);
  if (!lead) return { kind: "error", message: "Sign in as the Lead Investor" };
  const result = await proposeSolicitorFirm(lead, text(formData, "projectId"), {
    firmId: text(formData, "firmId"),
    hasLink: text(formData, "hasLink") === "yes",
    linkNote: text(formData, "linkNote"),
    note: text(formData, "note"),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(formData);
  return {
    kind: "done",
    message: "Firm chosen. The agent and PropLink have been told.",
  };
}

export async function withdrawChoiceAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const lead = await actor(Role.INVESTOR);
  if (!lead) return { kind: "error", message: "Sign in as the Lead Investor" };
  const result = await withdrawSolicitorChoice(lead, text(formData, "selectionId"));
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(formData);
  return { kind: "done", message: "Withdrawn. You can choose another firm." };
}

export async function answerChoiceAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const agent = await actor(Role.AGENT);
  if (!agent) return { kind: "error", message: "Sign in as the project's agent" };
  const response = text(formData, "response") === "CONFLICT" ? "CONFLICT" : "NO_LINK";
  const result = await answerSolicitorChoice(agent, text(formData, "selectionId"), {
    response,
    ...(response === "CONFLICT" ? { note: text(formData, "note") } : {}),
  });
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(formData);
  return {
    kind: "done",
    message:
      response === "CONFLICT"
        ? "Conflict raised. PropLink will review it before appointing."
        : "Thanks. Your answer is recorded.",
  };
}
