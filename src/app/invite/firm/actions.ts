"use server";

import { headers } from "next/headers";

import {
  inspectFirmNomination,
  nominateFirmSolicitor,
  NOMINATION_MESSAGES,
} from "@/services/projects/solicitorNominations";

export type FirmNominationView =
  | { kind: "ready"; firmName: string; projectTitle: string; expiresOn: string }
  | { kind: "problem"; message: string };

export type FirmNominateResult =
  | { kind: "done"; instructed: boolean; emailed: boolean }
  | { kind: "error"; message: string };

async function requestIp(): Promise<string> {
  const requestHeaders = await headers();
  return (
    requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    requestHeaders.get("x-real-ip") ||
    "unknown"
  );
}

export async function inspectFirmNominationAction(
  token: unknown,
): Promise<FirmNominationView> {
  const result = await inspectFirmNomination(token);
  if (!result.ok)
    return { kind: "problem", message: NOMINATION_MESSAGES[result.problem] };
  return {
    kind: "ready",
    firmName: result.firmName,
    projectTitle: result.projectTitle,
    expiresOn: result.expiresAt.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Europe/London",
    }),
  };
}

/** ADR-090: the appointed firm names the Solicitor who will act. */
export async function nominateFirmSolicitorAction(
  raw: unknown,
): Promise<FirmNominateResult> {
  const result = await nominateFirmSolicitor(raw, await requestIp());
  if (!result.ok) {
    return {
      kind: "error",
      message: "problem" in result ? NOMINATION_MESSAGES[result.problem] : result.message,
    };
  }
  return { kind: "done", instructed: result.instructed, emailed: result.emailed };
}
