/**
 * What each subscription is for, in the owner's words (Clarification
 * Answers §D, Q10): the subscription lets these roles chat; each new chat
 * also needs PropLink's authorisation (Brief v3.0 §9, ADR-096).
 * `includes` is the popup's checklist; every line restates that rule.
 */
export const PLAN_COPY: Record<
  string,
  { title: string; body: string; includes: string[] }
> = {
  AGENT: {
    title: "Agent",
    body: "Chat with Landlords about their properties, with investors on your projects, and with Buyers on your listings.",
    includes: [
      "Chat with Landlords about their properties",
      "Chat with investors on your projects",
      "Chat with Buyers on your listings",
    ],
  },
  LEAD_INVESTOR: {
    title: "Lead Investor",
    body: "Chat with the Agent and your Co-Investors on the projects you lead.",
    includes: ["Chat with the Agent on projects you lead", "Chat with your Co-Investors"],
  },
  CO_INVESTOR: {
    title: "Co-Investor",
    body: "Chat with the Agent and the Lead Investor on the projects you join.",
    includes: ["Chat with the Agent on projects you join", "Chat with the Lead Investor"],
  },
  // ADR-095 (Brief v3.0 §2, §8): approved Solicitors subscribe to be invited to bid.
  SOLICITOR: {
    title: "Solicitor",
    body: "Be invited to bid on PropLink projects in your regions, and work with each party on the projects you win.",
    includes: [
      "Invitations to bid on projects in your regions",
      "Your profile with your published fixed fees",
      "One-to-one chat with each party on your projects",
    ],
  },
};
