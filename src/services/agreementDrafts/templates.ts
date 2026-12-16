/**
 * Agreement templates and figure checks (ADR-106; Brief v3.0 §9). Pure: no
 * database, no provider.
 *
 * The templates here are PLACEHOLDERS. They are not legal wording and carry
 * a notice that the Solicitor must delete before approving, so placeholder
 * wording cannot reach e-signature by accident (OD-63).
 */

export type DraftKind =
  | "PROJECT"
  | "LANDLORD_AGENT"
  | "LANDLORD_INVESTOR"
  | "AGENT_INVESTOR"
  | "INVESTOR_CO_INVESTOR";

export const TEMPLATE_VERSION = 1;

export const PLACEHOLDER_NOTICE =
  "[PLACEHOLDER TEMPLATE: this wording has not been reviewed by a lawyer. Replace it with your firm's wording and delete this line before approving.]";

export const MISSING = (label: string) => `[MISSING: ${label}]`;

/** The project's own records, money in integer pence. */
export interface DraftFacts {
  projectTitle: string;
  mode: "REFURBISHMENT" | "DEVELOPMENT_JV";
  propertyAddress: string | null;
  purchasePence: bigint | null;
  marketValuePence: bigint | null;
  capitalRequiredPence: bigint | null;
  minimumPledgePence: bigint | null;
  expectedMonths: number | null;
  agentFee: { percentBasisPoints: number } | { fixedPence: bigint } | null;
  platformFeeBasisPoints: number | null;
  pledges: { party: string; pence: bigint; lead: boolean }[];
  /** Party tokens (see `partyToken`) the agreement kind includes. */
  hasLead: boolean;
}

export interface DraftFlag {
  kind: "missing" | "inconsistent" | "check";
  message: string;
  source: "records" | "ai" | "text";
}

export const formatPence = (pence: bigint): string => {
  const pounds = pence / BigInt(100);
  const rest = pence % BigInt(100);
  const whole = pounds.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rest === BigInt(0)
    ? `£${whole}`
    : `£${whole}.${rest.toString().padStart(2, "0")}`;
};

export const formatBasisPoints = (basisPoints: number): string =>
  `${(basisPoints / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

/**
 * People are never sent to the AI provider. The template carries tokens such
 * as {{name:AGENT}}, replaced with real names only after the AI has answered.
 */
export const partyToken = (key: string) => `{{name:${key}}}`;

const TEMPLATES: Record<DraftKind, { title: string; body: string }> = {
  PROJECT: {
    title: "Project agreement",
    body: `PROJECT AGREEMENT

Project: {{projectTitle}}
Property: {{propertyAddress}}

1. Parties
Agent: {{name:AGENT}}
Landlord: {{name:LANDLORD}}
Investors and their pledges:
{{pledgeLines}}

2. Purchase and funding
The property is to be bought for {{purchasePrice}}. Its estimated market value is {{marketValue}}.
The capital required is {{capitalRequired}}. The pledges above total {{pledgedTotal}}.
The expected length of the project is {{expectedMonths}}.

3. Profit shares
Each investor's share of the net profit follows their pledge as a proportion of the capital required, as recorded on the platform.

4. Fees
The Agent's sales fee is {{agentFee}}.
PropLink's platform fee is {{platformFee}} of the net profit.

5. Losses
[Set out how a loss is shared between the parties.]

6. Cancellation
[Set out what happens, and what is payable, if the project is cancelled.]

7. Money
No investment money is paid through PropLink. Funds move only through the Solicitor's client account.`,
  },
  LANDLORD_AGENT: {
    title: "Landlord and Agent agreement",
    body: `LANDLORD AND AGENT AGREEMENT

Project: {{projectTitle}}
Property: {{propertyAddress}}

1. Parties
Landlord: {{name:LANDLORD}}
Agent: {{name:AGENT}}

2. Appointment
The Landlord appoints the Agent to manage the sale of the property through this project.

3. Fee
The Agent's sales fee is {{agentFee}}.

4. Ending the appointment
[Set out how either party may end the appointment and what is then payable.]`,
  },
  LANDLORD_INVESTOR: {
    title: "Landlord and investors agreement",
    body: `LANDLORD AND INVESTORS AGREEMENT

Project: {{projectTitle}}
Property: {{propertyAddress}}

1. Parties
Landlord: {{name:LANDLORD}}
Investors and their pledges:
{{pledgeLines}}

2. Purchase
The investors agree to buy the property for {{purchasePrice}}.
The capital required is {{capitalRequired}}. The pledges above total {{pledgedTotal}}.

3. Completion
[Set out the completion date and the conditions for completion.]

4. Cancellation
[Set out what happens, and what is payable, if either side withdraws.]`,
  },
  AGENT_INVESTOR: {
    title: "Agent and investors agreement",
    body: `AGENT AND INVESTORS AGREEMENT

Project: {{projectTitle}}
Property: {{propertyAddress}}

1. Parties
Agent: {{name:AGENT}}
Investors and their pledges:
{{pledgeLines}}

2. The Agent's work
The Agent manages the project and the sale for the investors.

3. Fee
The Agent's sales fee is {{agentFee}}.

4. Reporting
[Set out what the Agent reports to the investors, and how often.]`,
  },
  INVESTOR_CO_INVESTOR: {
    title: "Lead Investor and Co-Investors agreement",
    body: `LEAD INVESTOR AND CO-INVESTORS AGREEMENT

Project: {{projectTitle}}
Property: {{propertyAddress}}

1. Parties and pledges
{{pledgeLines}}

2. Funding
The capital required is {{capitalRequired}}. The pledges above total {{pledgedTotal}}.
The smallest pledge accepted is {{minimumPledge}}.

3. Decisions
[Set out which decisions the Lead Investor takes alone and which need the Co-Investors.]

4. Losses
[Set out how a loss is shared between the investors.]`,
  },
};

export function templateFor(kind: DraftKind): {
  key: string;
  title: string;
  body: string;
} {
  const template = TEMPLATES[kind];
  return {
    key: `placeholder-${kind.toLowerCase()}`,
    title: template.title,
    body: `${PLACEHOLDER_NOTICE}\n\n${template.body}`,
  };
}

const total = (facts: DraftFacts) =>
  facts.pledges.reduce((sum, pledge) => sum + pledge.pence, BigInt(0));

/** The value for each {{placeholder}}; null means the records do not hold it. */
export function factValues(facts: DraftFacts): Record<string, string | null> {
  const money = (pence: bigint | null) =>
    pence !== null && pence > BigInt(0) ? formatPence(pence) : null;
  return {
    projectTitle: facts.projectTitle || null,
    propertyAddress: facts.propertyAddress,
    purchasePrice: money(facts.purchasePence),
    marketValue: money(facts.marketValuePence),
    capitalRequired: money(facts.capitalRequiredPence),
    minimumPledge: money(facts.minimumPledgePence),
    pledgedTotal: facts.pledges.length > 0 ? formatPence(total(facts)) : null,
    expectedMonths:
      facts.expectedMonths && facts.expectedMonths > 0
        ? `${facts.expectedMonths} month${facts.expectedMonths === 1 ? "" : "s"}`
        : null,
    agentFee: !facts.agentFee
      ? null
      : "fixedPence" in facts.agentFee
        ? `a fixed ${formatPence(facts.agentFee.fixedPence)}`
        : `${formatBasisPoints(facts.agentFee.percentBasisPoints)} of the sale price`,
    platformFee:
      facts.platformFeeBasisPoints !== null
        ? formatBasisPoints(facts.platformFeeBasisPoints)
        : null,
    pledgeLines:
      facts.pledges.length > 0
        ? facts.pledges
            .map(
              (pledge) =>
                `- ${pledge.lead ? "Lead Investor" : "Co-Investor"} ${partyToken(pledge.party)}: ${formatPence(pledge.pence)}`,
            )
            .join("\n")
        : null,
  };
}

const LABELS: Record<string, string> = {
  projectTitle: "project title",
  propertyAddress: "property address",
  purchasePrice: "purchase price",
  marketValue: "market value",
  capitalRequired: "capital required",
  minimumPledge: "smallest pledge",
  pledgedTotal: "total pledged",
  expectedMonths: "expected length of the project",
  agentFee: "Agent's sales fee",
  platformFee: "platform fee",
  pledgeLines: "investors and pledges",
};

/** Fills every figure placeholder from the records. Name tokens are left. */
export function fillTemplate(body: string, facts: DraftFacts): string {
  const values = factValues(facts);
  return body.replace(/\{\{([a-zA-Z]+)\}\}/g, (whole, key: string) =>
    key in values ? (values[key] ?? MISSING(LABELS[key] ?? key)) : whole,
  );
}

/** Replaces {{name:KEY}} tokens; an unknown party becomes a MISSING marker. */
export function fillNames(text: string, names: Record<string, string | null>): string {
  return text.replace(/\{\{name:([A-Za-z0-9_-]+)\}\}/g, (_whole, key: string) => {
    const name = names[key]?.trim();
    return name ? name : MISSING(`name of ${key.toLowerCase().replace(/_/g, " ")}`);
  });
}

/** What the records themselves show to be missing or inconsistent. */
export function checkFacts(facts: DraftFacts, kind: DraftKind): DraftFlag[] {
  const flags: DraftFlag[] = [];
  const add = (flagKind: DraftFlag["kind"], message: string) =>
    flags.push({ kind: flagKind, message, source: "records" });
  const values = factValues(facts);
  const used = new Set(
    [...TEMPLATES[kind].body.matchAll(/\{\{([a-zA-Z]+)\}\}/g)].map((match) => match[1]),
  );
  for (const key of used) {
    if (values[key] === null)
      add("missing", `The records have no ${LABELS[key] ?? key}.`);
  }
  const pledged = total(facts);
  const withPledges = used.has("pledgeLines");
  if (
    withPledges &&
    facts.pledges.length > 0 &&
    facts.capitalRequiredPence !== null &&
    pledged !== facts.capitalRequiredPence
  ) {
    add(
      "inconsistent",
      `The pledges total ${formatPence(pledged)} but the capital required is ${formatPence(facts.capitalRequiredPence)}.`,
    );
  }
  if (withPledges && facts.pledges.length > 0 && facts.hasLead) {
    if (!facts.pledges.some((pledge) => pledge.lead)) {
      add("inconsistent", "The Lead Investor has no pledge on record.");
    }
  }
  if (withPledges && facts.minimumPledgePence !== null) {
    const small = facts.pledges.filter(
      (pledge) => pledge.pence < facts.minimumPledgePence!,
    );
    if (small.length > 0) {
      add(
        "inconsistent",
        `${small.length} pledge${small.length === 1 ? " is" : "s are"} below the smallest pledge of ${formatPence(facts.minimumPledgePence)}.`,
      );
    }
  }
  if (
    used.has("purchasePrice") &&
    facts.purchasePence !== null &&
    facts.marketValuePence !== null &&
    facts.marketValuePence > BigInt(0) &&
    facts.purchasePence > facts.marketValuePence
  ) {
    add(
      "inconsistent",
      `The purchase price ${formatPence(facts.purchasePence)} is above the market value ${formatPence(facts.marketValuePence)}.`,
    );
  }
  return flags;
}

const AMOUNT = /£\s?\d[\d,]*(?:\.\d{1,2})?/g;
const normalise = (amount: string) => {
  const [whole, rest = ""] = amount.replace(/[£,\s]/g, "").split(".");
  return `${whole.replace(/^0+(?=\d)/, "")}.${rest.padEnd(2, "0")}`;
};

/**
 * Figures in a draft that the records do not hold. Run on what the AI wrote,
 * so an invented or altered amount is flagged, never trusted.
 */
export function unknownAmounts(text: string, facts: DraftFacts): string[] {
  const known = new Set<string>();
  const remember = (pence: bigint | null) => {
    if (pence !== null) known.add(normalise(formatPence(pence)));
  };
  remember(facts.purchasePence);
  remember(facts.marketValuePence);
  remember(facts.capitalRequiredPence);
  remember(facts.minimumPledgePence);
  remember(total(facts));
  if (facts.agentFee && "fixedPence" in facts.agentFee)
    remember(facts.agentFee.fixedPence);
  for (const pledge of facts.pledges) remember(pledge.pence);
  const unknown = new Set<string>();
  for (const match of text.match(AMOUNT) ?? []) {
    if (!known.has(normalise(match))) unknown.add(match.replace(/\s/g, ""));
  }
  return [...unknown];
}

/** What still stops a draft being approved; empty means it can be. */
export function approvalProblems(text: string): string[] {
  const problems: string[] = [];
  if (text.includes(PLACEHOLDER_NOTICE.slice(0, 22))) {
    problems.push("Delete the placeholder notice once the wording is yours.");
  }
  if (/\[MISSING:/.test(text)) problems.push("Fill in every [MISSING: …] item.");
  if (/\{\{[^}]*\}\}/.test(text)) problems.push("Replace every {{…}} placeholder.");
  if (/\[Set out [^\]]*\]/.test(text)) problems.push("Write every [Set out …] clause.");
  if (text.trim().length < 200) problems.push("The agreement is too short.");
  return problems;
}
