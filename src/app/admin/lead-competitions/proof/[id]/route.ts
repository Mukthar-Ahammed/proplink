import { NextResponse } from "next/server";

import { requireAdminPermission } from "@/lib/authz";
import { proofLinkForAdmin } from "@/services/projects/leadCompetition";

export const dynamic = "force-dynamic";

/** ADR-097: opens a proof of funds through a short-lived, audited link. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const authz = await requireAdminPermission("VERIFICATION");
  if (!authz.ok) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await params;
  const link = await proofLinkForAdmin(
    { profileId: authz.session.user.authUserId, legacyUserId: authz.session.user.id },
    id,
  );
  if (!link.ok) return NextResponse.json({ error: link.error }, { status: link.status });
  return NextResponse.redirect(new URL(link.data.url, _request.url), 303);
}
