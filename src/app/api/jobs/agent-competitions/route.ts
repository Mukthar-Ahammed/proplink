import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getServerEnv } from "@/env";
import { closeDueCompetitions } from "@/services/landlord/agentCompetition";

export const dynamic = "force-dynamic";

/**
 * Hourly: score agent competition rounds whose window has ended (ADR-092).
 * Rounds are also scored the moment anyone opens the listing, so this only
 * covers listings nobody is looking at. Same Bearer secret as the other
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
  const result = await closeDueCompetitions(new Date());
  console.info(JSON.stringify({ event: "jobs.agent_competitions", ...result }));
  return NextResponse.json({ ok: true, ...result });
}
