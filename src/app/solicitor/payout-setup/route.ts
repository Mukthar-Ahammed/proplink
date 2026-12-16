import { NextResponse } from "next/server";
import { z } from "zod";

import { Role } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/authz";
import { finishPayoutSetup, startPayoutSetup } from "@/services/solicitorFees/fees";

/**
 * Where the payment provider's hosted firm set-up sends the Solicitor back
 * (ADR-087). `step=return`: set-up finished or paused, so the firm's status
 * is refreshed. Without it (the provider's refresh link): a new set-up link
 * is opened. Either way the Solicitor ends on their project page.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const projectId = url.searchParams.get("project") ?? "";
  const authz = await requireRole(Role.SOLICITOR);
  if (!authz.ok) return NextResponse.redirect(new URL("/login", url));
  if (!z.uuid().safeParse(projectId).success) {
    return NextResponse.redirect(new URL("/solicitor", url));
  }
  const { user } = authz.session;
  const solicitor = {
    profileId: user.authUserId,
    legacyUserId: user.id,
    role: user.role,
  };
  const page = new URL(`/solicitor/projects/${projectId}`, url);

  if (url.searchParams.get("step") === "return") {
    const result = await finishPayoutSetup(solicitor, projectId);
    page.searchParams.set(
      "payouts",
      result.ok ? (result.data.payoutsEnabled ? "ready" : "pending") : "error",
    );
    return NextResponse.redirect(page);
  }
  const result = await startPayoutSetup(solicitor, projectId);
  if (!result.ok) {
    page.searchParams.set("payouts", "error");
    return NextResponse.redirect(page);
  }
  return NextResponse.redirect(new URL(result.data.url, url));
}
