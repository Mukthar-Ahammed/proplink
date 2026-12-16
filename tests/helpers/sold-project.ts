import type { Client } from "pg";

import { Role } from "@/generated/prisma/enums";
import { confirmSale, recordSale } from "@/services/projects/settlement";
import { advanceProject, recordCost } from "@/services/projects/works";

import { as, fundedProject, signAgreement } from "./project-flow";

/**
 * A JV project signed with Lead 50%, Co-Investor 30%, Landlord 20%, taken
 * through works to a confirmed sale (the project is SOLD). Callers mock rate
 * limits and email and set memory upload backends, like the settlement test.
 */
export async function soldProject(
  client: Client,
  options: { salePrice?: string; soldOn?: string } = {},
) {
  const p = await fundedProject(client, "DEVELOPMENT_JV");
  await signAgreement(client, p, {
    [p.lead.profileId]: "50",
    [p.co.profileId]: "30",
    [p.agent.profileId]: "0",
    [p.landlord.profileId]: "20",
  });
  const agent = as(p.agent, Role.AGENT);
  await advanceProject(as(p.lead, Role.INVESTOR), p.projectId, "IN_WORKS");
  await recordCost(agent, p.projectId, {
    category: "CONTRACTOR",
    description: "Full refurbishment",
    amount: "20000",
    incurredOn: "2026-12-01",
  });
  await advanceProject(as(p.lead, Role.INVESTOR), p.projectId, "COMPLETED");
  await advanceProject(agent, p.projectId, "LISTED_FOR_SALE");
  const sale = await recordSale(agent, p.projectId, {
    salePrice: options.salePrice ?? "300000",
    soldOn: options.soldOn ?? "2027-03-01",
  });
  if (!sale.ok) throw new Error(sale.error);
  const confirmed = await confirmSale(as(p.solicitor, Role.SOLICITOR), p.projectId);
  if (!confirmed.ok) throw new Error(confirmed.error);
  return p;
}
