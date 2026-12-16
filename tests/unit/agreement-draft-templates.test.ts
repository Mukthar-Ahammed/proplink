import { describe, expect, it } from "vitest";

import {
  approvalProblems,
  checkFacts,
  fillNames,
  fillTemplate,
  formatPence,
  PLACEHOLDER_NOTICE,
  templateFor,
  unknownAmounts,
  type DraftFacts,
  type DraftKind,
} from "@/services/agreementDrafts/templates";

const P = (pounds: number) => BigInt(pounds * 100);

const FACTS: DraftFacts = {
  projectTitle: "Mill Lane refurbishment",
  mode: "REFURBISHMENT",
  propertyAddress: "1 Mill Lane, LS1 4AB",
  purchasePence: P(80000),
  marketValuePence: P(120000),
  capitalRequiredPence: P(100000),
  minimumPledgePence: P(5000),
  expectedMonths: 9,
  agentFee: { percentBasisPoints: 150 },
  platformFeeBasisPoints: 100,
  pledges: [
    { party: "INVESTOR_1", pence: P(60000), lead: true },
    { party: "INVESTOR_2", pence: P(40000), lead: false },
  ],
  hasLead: true,
};

const KINDS: DraftKind[] = [
  "PROJECT",
  "LANDLORD_AGENT",
  "LANDLORD_INVESTOR",
  "AGENT_INVESTOR",
  "INVESTOR_CO_INVESTOR",
];

describe("agreement draft templates (ADR-106)", () => {
  it("marks every template as a placeholder", () => {
    for (const kind of KINDS) {
      const template = templateFor(kind);
      expect(template.body.startsWith(PLACEHOLDER_NOTICE)).toBe(true);
      expect(template.key).toContain("placeholder");
    }
  });

  it("fills figures from the records and leaves names as tokens", () => {
    const text = fillTemplate(templateFor("PROJECT").body, FACTS);
    expect(text).toContain("bought for £80,000");
    expect(text).toContain("capital required is £100,000");
    expect(text).toContain("total £100,000");
    expect(text).toContain("1.5% of the sale price");
    expect(text).toContain("platform fee is 1% of the net profit");
    expect(text).toContain("- Lead Investor {{name:INVESTOR_1}}: £60,000");
    expect(text).toContain("{{name:AGENT}}");
    expect(text).not.toMatch(/\{\{[a-zA-Z]+\}\}/);
    expect(checkFacts(FACTS, "PROJECT")).toEqual([]);
    expect(unknownAmounts(text, FACTS)).toEqual([]);
  });

  it("writes a MISSING marker and flags what the records lack", () => {
    const facts = { ...FACTS, propertyAddress: null, agentFee: null };
    const text = fillTemplate(templateFor("PROJECT").body, facts);
    expect(text).toContain("[MISSING: property address]");
    expect(text).toContain("[MISSING: Agent's sales fee]");
    const flags = checkFacts(facts, "PROJECT");
    expect(flags.map((flag) => flag.kind)).toEqual(["missing", "missing"]);
    // A kind that does not use a figure does not flag it.
    expect(checkFacts({ ...FACTS, expectedMonths: null }, "LANDLORD_AGENT")).toEqual([]);
  });

  it("flags figures that disagree", () => {
    const short = {
      ...FACTS,
      pledges: [
        { party: "INVESTOR_1", pence: P(60000), lead: false },
        { party: "INVESTOR_2", pence: P(1000), lead: false },
      ],
      purchasePence: P(130000),
    };
    const messages = checkFacts(short, "PROJECT").map((flag) => flag.message);
    expect(messages).toEqual([
      "The pledges total £61,000 but the capital required is £100,000.",
      "The Lead Investor has no pledge on record.",
      "1 pledge is below the smallest pledge of £5,000.",
      "The purchase price £130,000 is above the market value £120,000.",
    ]);
  });

  it("finds amounts the records do not hold", () => {
    const text = "Price £80,000.00, deposit £ 8,000 and a fee of £1,250.50.";
    expect(unknownAmounts(text, FACTS)).toEqual(["£8,000", "£1,250.50"]);
  });

  it("puts names in after filling, and marks a missing name", () => {
    const text = fillNames("Agent: {{name:AGENT}}\nLandlord: {{name:LANDLORD}}", {
      AGENT: "Asha Patel",
      LANDLORD: " ",
    });
    expect(text).toBe("Agent: Asha Patel\nLandlord: [MISSING: name of landlord]");
  });

  it("refuses approval until the draft is the Solicitor's own wording", () => {
    const raw = fillNames(fillTemplate(templateFor("PROJECT").body, FACTS), {
      AGENT: "Asha Patel",
      LANDLORD: "Li Wei",
      INVESTOR_1: "Sam Lead",
      INVESTOR_2: "Jo Co",
    });
    expect(approvalProblems(raw)).toEqual([
      "Delete the placeholder notice once the wording is yours.",
      "Write every [Set out …] clause.",
    ]);
    const edited = raw
      .replace(`${PLACEHOLDER_NOTICE}\n\n`, "")
      .replace(/\[Set out [^\]]*\]/g, "Agreed wording.");
    expect(approvalProblems(edited)).toEqual([]);
    expect(approvalProblems(`${edited}\n[MISSING: x] {{name:Y}}`)).toHaveLength(2);
    expect(approvalProblems("Short.")).toEqual(["The agreement is too short."]);
  });

  it("formats pence", () => {
    expect(formatPence(BigInt(123456789))).toBe("£1,234,567.89");
    expect(formatPence(BigInt(500000))).toBe("£5,000");
  });
});
