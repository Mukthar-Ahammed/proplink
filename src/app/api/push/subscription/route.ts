import { NextResponse } from "next/server";

import { requireUser } from "@/lib/authz";
import { removePushSubscription, savePushSubscription } from "@/services/push/push";

/** Web push (ADR-107): this browser's subscription for the signed-in member. */
export async function POST(request: Request) {
  const authz = await requireUser();
  if (!authz.ok) return authz.response;
  const body = await request.json().catch(() => null);
  const result = await savePushSubscription(authz.session.user.authUserId, body);
  if (!result.ok)
    return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const authz = await requireUser();
  if (!authz.ok) return authz.response;
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
  await removePushSubscription(authz.session.user.authUserId, body?.endpoint);
  return NextResponse.json({ ok: true });
}
