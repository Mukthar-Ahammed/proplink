import "server-only";

import {
  LandlordDesiredOutcome,
  LandlordPropertyKind,
  LandlordTextSource,
  Role,
} from "@/generated/prisma/enums";
import {
  CONDITION_TAGS,
  conditionTagLabel,
  type ConditionTagValue,
} from "@/lib/landlordListingOptions";
import { postcodeDistrict } from "@/lib/postcode";
import { draftListingWithAi } from "@/services/ai/listingAssistant";

/**
 * Listing text written for the Landlord (ADR-083). From the short form's
 * answers the server writes the title, description, defects and work needed:
 * with the AI assistant when it is on, otherwise (or when it fails or is
 * slow) with a fixed template, so the listing is never left empty.
 *
 * Address rule: the street and full postcode never reach the AI and are
 * stripped from anything written, because agents read this text before the
 * Landlord accepts them (address-on-acceptance, OD-36).
 */

export type AutofillAnswers = {
  propertyKind: LandlordPropertyKind | null;
  propertyType: string | null;
  conditionTags: readonly ConditionTagValue[];
  conditionNote: string | null;
  desiredOutcome: LandlordDesiredOutcome | null;
  landAreaSqm: number | null;
  /** Town (typed, or the district from the postcode lookup). */
  town: string | null;
  postcode: string | null;
  addressLine1: string | null;
};

export type ListingText = {
  title: string;
  description: string;
  defects: string | null;
  requiredWork: string | null;
  textSource: LandlordTextSource;
};

/** Generous: the provider has its own timeout; this keeps the form responsive. */
export const AI_WAIT_MS = 20_000;

// Full UK postcodes anywhere in a sentence. The district alone ("LS6") is fine.
const FULL_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "Flat 3, 12a Mill Lane" → "Mill Lane"; null when too short to match safely. */
export function streetName(addressLine1: string | null): string | null {
  if (!addressLine1) return null;
  const street = addressLine1
    .replace(/^\s*(?:(?:flat|apartment|unit)\s+\w+\s*,?\s*)?/i, "")
    .replace(/^\s*\d+[a-z]?(?:\s*-\s*\d+[a-z]?)?\s*,?\s*/i, "")
    .trim();
  return street.length >= 5 ? street : null;
}

function addressPatterns(address: { addressLine1: string | null }): RegExp[] {
  const patterns: RegExp[] = [];
  const line = address.addressLine1?.trim();
  if (line && line.length >= 5) patterns.push(new RegExp(escapeRegExp(line), "gi"));
  const street = streetName(address.addressLine1);
  if (street) patterns.push(new RegExp(`\\b${escapeRegExp(street)}\\b`, "gi"));
  return patterns;
}

/** True when free text names the full postcode or the street of this listing. */
export function containsAddressDetails(
  text: string | null | undefined,
  address: { addressLine1: string | null },
): boolean {
  if (!text) return false;
  if (new RegExp(FULL_POSTCODE.source, "i").test(text)) return true;
  return addressPatterns(address).some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

/** Removes full postcodes and the listing's street from generated text. */
export function removeAddressDetails(
  text: string,
  address: { addressLine1: string | null },
): string {
  let out = text.replace(FULL_POSTCODE, "");
  for (const pattern of addressPatterns(address)) out = out.replace(pattern, "");
  return out
    .replace(/\(\s*\)/g, "")
    .replace(/\b(?:on|at|in|off)[ \t]*(?=[ \t]*(?:[,.;:]|$))/gim, "")
    .replace(/[ \t]+([,.;:])/g, "$1")
    .replace(/,(?:[ \t]*,)+/g, ",")
    .replace(/,([.;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function area(answers: AutofillAnswers): string {
  const district = answers.postcode ? postcodeDistrict(answers.postcode) : "";
  const town = answers.town?.trim() ?? "";
  if (town && district) return `${town} (${district})`;
  return town || district;
}

function typeLabel(answers: AutofillAnswers): string {
  const type = answers.propertyType?.trim();
  if (type && !/^other( land)?$/i.test(type)) return type;
  return answers.propertyKind === LandlordPropertyKind.LAND
    ? "Development land"
    : "Property";
}

function sentenceCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function withArticle(noun: string): string {
  const lower = noun.toLowerCase();
  if (lower.endsWith("land")) return lower;
  return `${/^[aeiou]/.test(lower) ? "an" : "a"} ${lower}`;
}

function tagLines(tags: readonly ConditionTagValue[], key: "defect" | "work"): string[] {
  return CONDITION_TAGS.flatMap((tag) =>
    tags.includes(tag.value) && key in tag ? [(tag as Record<string, string>)[key]] : [],
  );
}

/** Deterministic text: used when AI is off, slow or fails. Never empty. */
export function templateText(answers: AutofillAnswers): Omit<ListingText, "textSource"> {
  const kind = typeLabel(answers);
  const where =
    answers.town?.trim() || (answers.postcode ? postcodeDistrict(answers.postcode) : "");
  const needsRefurb =
    answers.conditionTags.includes("FULL_REFURBISHMENT") ||
    answers.desiredOutcome === LandlordDesiredOutcome.REFURBISHMENT;
  const suffix =
    answers.propertyKind === LandlordPropertyKind.LAND
      ? ""
      : needsRefurb
        ? " needing refurbishment"
        : "";
  const title = `${sentenceCase(kind)}${where ? ` in ${where}` : ""}${suffix}`
    .slice(0, 120)
    .trim();

  const defects = tagLines(answers.conditionTags, "defect");
  const work = tagLines(answers.conditionTags, "work");
  const reported = answers.conditionTags.map((tag) =>
    conditionTagLabel(tag).toLowerCase(),
  );
  const place = area(answers);
  const description = [
    `${sentenceCase(withArticle(kind))}${place ? ` in ${place}` : ""}, offered privately to PropLink-verified agents.`,
    reported.length > 0 ? `The owner reports: ${reported.join("; ")}.` : "",
    answers.conditionNote
      ? `Owner's note: ${answers.conditionNote.replace(/[.\s]+$/, "")}.`
      : "",
    answers.landAreaSqm
      ? `The land is about ${answers.landAreaSqm.toLocaleString("en-GB")} square metres.`
      : "",
    answers.desiredOutcome === LandlordDesiredOutcome.DEVELOPMENT_JV
      ? "The owner is open to a development joint venture."
      : answers.desiredOutcome === LandlordDesiredOutcome.REFURBISHMENT
        ? "The owner is looking for a refurbishment partner."
        : "",
    "Full details, measurements and photos will be added by the agent after a site visit.",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    title: title.length >= 3 ? title : "Property listing",
    description: description.slice(0, 5000),
    defects: defects.length > 0 ? defects.join(" ") : null,
    requiredWork: work.length > 0 ? work.join(" ") : null,
  };
}

function scrub(text: ListingText, address: { addressLine1: string | null }): ListingText {
  const clean = (value: string | null) => {
    if (!value) return null;
    const out = removeAddressDetails(value, address);
    return out.length > 0 ? out : null;
  };
  const title = removeAddressDetails(text.title, address);
  return {
    ...text,
    title: title.length >= 3 ? title.slice(0, 120) : "Property listing",
    description:
      clean(text.description) ??
      "Property offered privately to PropLink-verified agents.",
    defects: clean(text.defects),
    requiredWork: clean(text.requiredWork),
  };
}

function timeout(ms: number): Promise<null> {
  return new Promise((resolve) => setTimeout(() => resolve(null), ms));
}

/**
 * Writes the listing text. The AI receives only the kind, type, town and
 * postcode district, the condition answers and the outcome; never the street,
 * full postcode or any personal details.
 */
export async function writeListingText(
  actor: { profileId: string; role: Role },
  answers: AutofillAnswers,
  options: { waitMs?: number } = {},
): Promise<ListingText> {
  const template = templateText(answers);
  const address = { addressLine1: answers.addressLine1 };
  const labels = answers.conditionTags.map(conditionTagLabel);
  const aiInput = {
    propertyKind: answers.propertyKind,
    propertyType: answers.propertyType ?? "",
    location: area(answers),
    condition: [labels.join(", "), answers.conditionNote ?? ""]
      .filter(Boolean)
      .join(". "),
    defects: tagLines(answers.conditionTags, "defect").join(" "),
    requiredWork: tagLines(answers.conditionTags, "work").join(" "),
    desiredOutcome: answers.desiredOutcome,
    extra: answers.landAreaSqm
      ? `Land area about ${answers.landAreaSqm} square metres`
      : "",
  };

  let ai: Awaited<ReturnType<typeof draftListingWithAi>> | null = null;
  try {
    ai = await Promise.race([
      draftListingWithAi(actor, aiInput),
      timeout(options.waitMs ?? AI_WAIT_MS),
    ]);
  } catch {
    ai = null;
  }

  if (ai?.ok && ai.draft.description.trim().length > 0) {
    return scrub(
      {
        title: template.title,
        description: ai.draft.description,
        defects: ai.draft.defects || template.defects,
        requiredWork: ai.draft.requiredWork || template.requiredWork,
        textSource: LandlordTextSource.AI,
      },
      address,
    );
  }
  return scrub({ ...template, textSource: LandlordTextSource.TEMPLATE }, address);
}
