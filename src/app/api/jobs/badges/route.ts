import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getServerEnv } from "@/env";
import { reconcileBadges } from "@/services/reputation/standing";

export const dynamic = "force-dynamic";

/**
 * Daily: reconcile badges from system data (ADR-104; Brief §10). Awards the
 * milestones, Fast Finisher, Top Rated and last month's Monthly Top places
 * that now hold, and revokes any that no longer do (for example after an
 * upheld complaint). Same Bearer secret as the other jobs; counts only.
 */
export async function GET(request: Request) {
  const secret = getServerEnv().CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Job not configured" }, { status: 503 });
  }
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  const result = await reconcileBadges(new Date());
  console.info(JSON.stringify({ event: "jobs.badges", ...result }));
  return NextResponse.json({ ok: true, ...result });
}
