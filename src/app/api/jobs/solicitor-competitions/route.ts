import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { getServerEnv } from "@/env";
import { advanceSolicitorCompetitions } from "@/services/projects/solicitorCompetition";

export const dynamic = "force-dynamic";

/**
 * Hourly: move Solicitor rounds on (ADR-099): open rounds for projects
 * whose Lead was confirmed, extend empty windows, score closed rounds and
 * end rounds whose Solicitor was appointed. Rounds also move on whenever
 * anyone opens the project. Same Bearer secret as the other jobs; refuses
 * to run without it. Returns counts only.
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
  const result = await advanceSolicitorCompetitions(new Date());
  console.info(JSON.stringify({ event: "jobs.solicitor_competitions", ...result }));
  return NextResponse.json({ ok: true, ...result });
}
