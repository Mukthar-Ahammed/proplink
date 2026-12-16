import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { approvedFirm, person, subscribe, type Person } from "./project-fixtures";

/**
 * Solicitor competition fixtures (ADR-099): an approved Solicitor member
 * (application approved by an Admin, linked to an approved panel firm),
 * subscribed unless asked otherwise.
 */
export async function solicitorMember(
  client: Client,
  admin: Person,
  options: {
    regions?: string[];
    workTypes?: string[];
    subscribed?: boolean;
    firmName?: string;
  } = {},
): Promise<Person & { firmId: string }> {
  const solicitor = await person(client, "SOLICITOR", { kyc: false });
  const firmId = await approvedFirm(
    client,
    admin,
    options.firmName ?? "Harbour & Vale LLP",
  );
  await client.query(
    `INSERT INTO public.solicitor_applications (id, "profileId", status, "firmName", regions, "workTypes",
       "firmId", "submittedAt", "decidedAt", "decidedBy", "updatedAt")
     VALUES ($1, $2, 'APPROVED', 'Harbour & Vale LLP', $3, $4, $5, now(), now(), $6, now())`,
    [
      randomUUID(),
      solicitor.profileId,
      options.regions ?? ["Yorkshire and the Humber"],
      options.workTypes ?? ["Residential conveyancing", "Joint venture agreements"],
      firmId,
      admin.profileId,
    ],
  );
  if (options.subscribed ?? true)
    await subscribe(client, solicitor.profileId, "SOLICITOR");
  return { ...solicitor, firmId };
}

export const BID = (fee: string, overrides: Record<string, unknown> = {}) => ({
  fee,
  disbursements: "450",
  disbursementsNote: "Searches and Land Registry fees",
  noConflict: true,
  ...overrides,
});
