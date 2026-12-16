"use server";

import { revalidatePath } from "next/cache";

import { ReportConditionArea, Role } from "@/generated/prisma/enums";
import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";
import { requireRole } from "@/lib/authz";
import type { AgentActor } from "@/services/landlord/marketplace";
import {
  attachReportFile,
  MAX_BUDGET_ITEMS,
  MAX_COMPARABLES,
  saveReport,
  submitReport,
  updateReportFile,
  writeReportDescription,
} from "@/services/landlord/propertyReports";
import {
  createIllustration,
  removeIllustration,
} from "@/services/landlord/reportIllustrations";

export type ReportState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

const text = (formData: FormData, key: string) => String(formData.get(key) ?? "");

async function agentActor(): Promise<AgentActor | null> {
  const authz = await requireRole(Role.AGENT);
  if (!authz.ok) return null;
  const { user } = authz.session;
  return { profileId: user.authUserId, legacyUserId: user.id, role: user.role };
}

function refresh(listingId: string) {
  revalidatePath(`/agent/reports/${listingId}`);
}

function fieldsFrom(formData: FormData) {
  return {
    title: text(formData, "title"),
    description: text(formData, "description"),
    bedrooms: text(formData, "bedrooms"),
    bathrooms: text(formData, "bathrooms"),
    receptions: text(formData, "receptions"),
    floorAreaSqm: text(formData, "floorAreaSqm"),
    plotAreaSqm: text(formData, "plotAreaSqm"),
    tenure: text(formData, "tenure"),
    leaseYears: text(formData, "leaseYears"),
    epcRating: text(formData, "epcRating"),
    councilTaxBand: text(formData, "councilTaxBand"),
    yearBuilt: text(formData, "yearBuilt"),
    parking: text(formData, "parking"),
    garden: text(formData, "garden"),
    worksLow: text(formData, "worksLow"),
    worksHigh: text(formData, "worksHigh"),
    worksNotes: text(formData, "worksNotes"),
    valueNow: text(formData, "valueNow"),
    valueAfterWorks: text(formData, "valueAfterWorks"),
    proposedPrice: text(formData, "proposedPrice"),
    forecastSale: text(formData, "forecastSale"),
    targetFinishOn: text(formData, "targetFinishOn"),
    budget: Array.from({ length: MAX_BUDGET_ITEMS }, (_, i) => ({
      label: text(formData, `budget-${i}-label`),
      low: text(formData, `budget-${i}-low`),
      high: text(formData, `budget-${i}-high`),
    })),
    comparables: (["VALUATION", "FORECAST"] as const).flatMap((purpose) =>
      Array.from({ length: MAX_COMPARABLES }, (_, i) => ({
        purpose,
        description: text(formData, `cmp-${purpose}-${i}-description`),
        price: text(formData, `cmp-${purpose}-${i}-price`),
        soldOn: text(formData, `cmp-${purpose}-${i}-soldOn`),
        source: text(formData, `cmp-${purpose}-${i}-source`),
      })),
    ),
    conditions: Object.values(ReportConditionArea).map((area) => ({
      area,
      rating: text(formData, `rating-${area}`),
      note: text(formData, `note-${area}`),
    })),
  };
}

/** Save the working copy; "describe" also writes the description; "submit" sends it. */
export async function saveReportAction(
  _previous: ReportState,
  formData: FormData,
): Promise<ReportState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const listingId = text(formData, "listingId");
  const intent = text(formData, "intent");
  const saved = await saveReport(agent, listingId, fieldsFrom(formData));
  if (!saved.ok) return { kind: "error", message: saved.error };
  let message = "Saved. Only you can see it until you submit.";
  if (intent === "describe") {
    const written = await writeReportDescription(agent, listingId);
    if (!written.ok) return { kind: "error", message: written.error };
    message = "Description written. Check it and save.";
  }
  if (intent === "submit") {
    const sent = await submitReport(agent, listingId);
    if (!sent.ok) return { kind: "error", message: sent.error };
    message =
      sent.data.version === 1
        ? "Report sent to the landlord."
        : `Version ${sent.data.version} sent to the landlord.`;
    revalidatePath(`/agent/marketplace/${listingId}`);
  }
  refresh(listingId);
  return { kind: "done", message };
}

/** Called after an upload through the secure pipeline. */
export async function attachReportFileAction(
  listingId: string,
  fileId: string,
  kind: string,
  label: string,
): Promise<{ ok: boolean; error?: string }> {
  const agent = await agentActor();
  if (!agent) return { ok: false, error: "Sign in as an Agent" };
  const result = await attachReportFile(agent, listingId, fileId, kind, label);
  if (!result.ok) return { ok: false, error: result.error };
  refresh(listingId);
  return { ok: true };
}

/** Remove, relabel, make cover, or move a file. */
export async function reportFileAction(formData: FormData): Promise<void> {
  const agent = await agentActor();
  if (!agent) return;
  const listingId = text(formData, "listingId");
  await updateReportFile(
    agent,
    listingId,
    text(formData, "fileId"),
    text(formData, "intent"),
    text(formData, "label"),
  );
  refresh(listingId);
}

/** ADR-111: an illustrative "after" picture of one report photo. */
export async function createIllustrationAction(
  _previous: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const agent = await agentActor();
  if (!agent) return { kind: "error", message: "Sign in as an Agent" };
  const listingId = text(formData, "listingId");
  const result = await createIllustration(
    agent,
    listingId,
    text(formData, "beforeFileId"),
    text(formData, "brief"),
  );
  if (!result.ok) return { kind: "error", message: result.error };
  refresh(listingId);
  return {
    kind: "done",
    message: "Picture made. It goes to the landlord with the next version you submit.",
  };
}

export async function removeIllustrationAction(formData: FormData): Promise<void> {
  const agent = await agentActor();
  if (!agent) return;
  const listingId = text(formData, "listingId");
  await removeIllustration(agent, listingId, text(formData, "illustrationId"));
  refresh(listingId);
}
