import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getServerEnv } from "@/env";
import { advanceLeadCompetitions } from "@/services/projects/leadCompetition";

export const dynamic = "force-dynamic";

/**
 * Hourly: move Lead Investor rounds on (ADR-097): close windows, score once
 * every proof of funds is checked, and pass lapsed offers down.
 * Rounds also move on whenever anyone opens the project, so this only
 * covers projects nobody is looking at. Same Bearer secret as the other
 * jobs; refuses to run without it. Returns counts only.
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
  const result = await advanceLeadCompetitions(new Date());
  console.info(JSON.stringify({ event: "jobs.lead_competitions", ...result }));
  return NextResponse.json({ ok: true, ...result });
}
