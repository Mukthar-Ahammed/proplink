import type { Client } from "pg";

import { Role } from "@/generated/prisma/enums";
import {
  currentCoInvestorRound,
  submitCoInvestorOffer,
} from "@/services/projects/coInvestorCompetition";

import { person, type Person } from "./project-fixtures";

const as = (p: Person, role: Role) => ({ ...p, role });

/**
 * ADR-103: on a competition-led project Co-Investors join by offer. Sends
 * each offer in the live round, then decides it as if its window had closed.
 * Returns the investors in the order given.
 */
export async function coInvestorsJoin(
  client: Client,
  projectId: string,
  offers: { amount: string; sharePercent: string; investor?: Person }[],
): Promise<Person[]> {
  const round = await currentCoInvestorRound(projectId);
  if (!round) throw new Error("no Co-Investor round");
  const people: Person[] = [];
  for (const offer of offers) {
    const investor = offer.investor ?? (await person(client, "INVESTOR"));
    const sent = await submitCoInvestorOffer(as(investor, Role.INVESTOR), projectId, {
      amount: offer.amount,
      sharePercent: offer.sharePercent,
    });
    if (!sent.ok) throw new Error(`offer: ${sent.error}`);
    people.push(investor);
  }
  await currentCoInvestorRound(projectId, new Date(round.closesAt.getTime() + 60_000));
  return people;
}
