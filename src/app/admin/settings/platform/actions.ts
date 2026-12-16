"use server";

import { revalidatePath } from "next/cache";

import { requireAdminPermission } from "@/lib/authz";
import { COMPETITION_KINDS, COMPETITIONS } from "@/services/scoring/engine";
import { updatePlatformSettings } from "@/services/scoring/platformSettings";

export type SettingsState =
  | { kind: "idle" }
  | { kind: "error"; message: string }
  | { kind: "saved"; version: number };

/** Field names are flat (`weights.AGENT.fee`); the service validates the values. */
export async function savePlatformSettingsAction(
  _previous: SettingsState,
  formData: FormData,
): Promise<SettingsState> {
  const authz = await requireAdminPermission("SYSTEM_INTEGRATIONS");
  if (!authz.ok) return { kind: "error", message: "Admin access required" };

  const field = (name: string) => formData.get(name);
  const weights = Object.fromEntries(
    COMPETITION_KINDS.map((kind) => [
      kind,
      Object.fromEntries(
        COMPETITIONS[kind].factors.map((factor) => [
          factor.key,
          field(`weights.${kind}.${factor.key}`),
        ]),
      ),
    ]),
  );
  const milestones = String(field("badges.milestones") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const result = await updatePlatformSettings(
    { profileId: authz.session.user.authUserId, legacyUserId: authz.session.user.id },
    {
      weights,
      windows: {
        agentHours: field("windows.agentHours"),
        leadHours: field("windows.leadHours"),
        solicitorHours: field("windows.solicitorHours"),
        coInvestorHours: field("windows.coInvestorHours"),
        winnerConfirmHours: field("windows.winnerConfirmHours"),
      },
      valuationGapBasisPoints: field("valuationGapBasisPoints"),
      agentMinFeeBasisPoints: field("agentMinFeeBasisPoints"),
      callsPerMonth: {
        AGENT: field("callsPerMonth.AGENT"),
        LEAD_INVESTOR: field("callsPerMonth.LEAD_INVESTOR"),
        CO_INVESTOR: field("callsPerMonth.CO_INVESTOR"),
        SOLICITOR: field("callsPerMonth.SOLICITOR"),
      },
      badges: {
        milestones,
        topRatedMinTenths: field("badges.topRatedMinTenths"),
        topRatedMinReviews: field("badges.topRatedMinReviews"),
        fastFinisherMinProjects: field("badges.fastFinisherMinProjects"),
        monthlyTopPlaces: field("badges.monthlyTopPlaces"),
      },
      complaints: { penaltyDays: field("complaints.penaltyDays") },
      perks: {
        earlyNoticeHours: field("perks.earlyNoticeHours"),
        featuredProfiles: field("perks.featuredProfiles") === "on",
      },
    },
    typeof field("note") === "string" ? (field("note") as string) : null,
  );
  if (!result.ok) return { kind: "error", message: result.error };
  revalidatePath("/admin/settings/platform");
  revalidatePath("/how-scoring-works");
  return { kind: "saved", version: result.version };
}
