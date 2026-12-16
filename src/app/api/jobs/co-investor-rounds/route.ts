import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getServerEnv } from "@/env";
import { advanceCoInvestorRounds } from "@/services/projects/coInvestorCompetition";

export const dynamic = "force-dynamic";

/**
 * Hourly: move Co-Investor rounds on (ADR-103): open rounds where the Lead
 * has pledged and money is still needed, extend empty windows, decide closed
 * rounds (rank and fill top-down) and fail rounds whose project stopped
 * raising. Rounds also move on whenever anyone opens the project. Same
 * Bearer secret as the other jobs; refuses to run without it. Counts only.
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
  const result = await advanceCoInvestorRounds(new Date());
  console.info(JSON.stringify({ event: "jobs.co_investor_rounds", ...result }));
  return NextResponse.json({ ok: true, ...result });
}
