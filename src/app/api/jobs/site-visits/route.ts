import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getServerEnv } from "@/env";
import { expireStaleVisits, remindUpcomingVisits } from "@/services/landlord/siteVisits";

export const dynamic = "force-dynamic";

/**
 * Hourly site-visit housekeeping (ADR-084): remind both sides of visits in
 * the next 24 hours (once each), and expire requests whose times have all
 * passed and confirmed visits never marked done. Same Bearer secret as the
 * other jobs; refuses to run without it. Returns counts only.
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
  const now = new Date();
  const reminders = await remindUpcomingVisits(now);
  const expiry = await expireStaleVisits(now);
  console.info(JSON.stringify({ event: "jobs.site_visits", ...reminders, ...expiry }));
  return NextResponse.json({ ok: true, ...reminders, ...expiry });
}
