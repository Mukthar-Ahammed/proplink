import type {
  AgreementDraftInput,
  AgreementDraftResult,
  AiProvider,
  ListingAssistantInput,
  ListingDraftResult,
  ReviewAssessInput,
  ReviewAssessmentResult,
} from "@/services/ai/types";

/** Words the mock treats as abuse; the real model judges context. */
const MOCK_ABUSE = /\b(idiot|stupid|scam+er|crook|liar|moron|thief)\b/i;
const MOCK_POSITIVE =
  /\b(excellent|great|brilliant|professional|helpful|recommend|quick)\b/gi;
const MOCK_NEGATIVE = /\b(poor|slow|rude|late|bad|terrible|awful|unhelpful|ignored)\b/gi;

/**
 * Local-development provider: builds a plain draft from the Landlord's own
 * answers, deterministically, with no network call. Refused in production.
 */
export class MockAiProvider implements AiProvider {
  readonly name = "mock" as const;
  readonly model = "mock-listing-assistant";
  readonly maxOutputTokens = 800;

  async draftListing(input: ListingAssistantInput): Promise<ListingDraftResult> {
    const kind = input.propertyKind === "LAND" ? "plot of land" : "property";
    const type = input.propertyType || kind;
    const where = input.location ? ` in ${input.location}` : "";
    const outcome =
      input.desiredOutcome === "DEVELOPMENT_JV"
        ? "The owner is open to a development joint venture."
        : input.desiredOutcome === "REFURBISHMENT"
          ? "The owner is looking for a refurbishment partner."
          : "";
    const description = [
      `[Mock draft] A ${type}${where} offered privately to verified agents.`,
      input.condition ? `Condition: ${input.condition}.` : "",
      input.extra ? `Further details: ${input.extra}.` : "",
      outcome,
    ]
      .filter(Boolean)
      .join(" ");
    const draft = {
      description,
      defects: input.defects ? `Reported defects: ${input.defects}.` : "",
      requiredWork: input.requiredWork ? `Work needed: ${input.requiredWork}.` : "",
    };
    const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
    return {
      draft,
      model: this.model,
      usage: {
        inputTokens: 200 + words(Object.values(input).join(" ")),
        outputTokens: words(Object.values(draft).join(" ")),
      },
    };
  }

  /** Deterministic: keyword counts only, so tests can predict the result. */
  async assessReview(input: ReviewAssessInput): Promise<ReviewAssessmentResult> {
    const positive = input.body.match(MOCK_POSITIVE)?.length ?? 0;
    const negative = input.body.match(MOCK_NEGATIVE)?.length ?? 0;
    const suggestedRating = Math.min(5, Math.max(1, 3 + positive - negative));
    const abusive = MOCK_ABUSE.test(input.body);
    const text = input.body.replace(/\s+/g, " ").trim();
    return {
      model: "mock-review-assistant",
      usage: { inputTokens: 120 + text.length / 4, outputTokens: 60 },
      assessment: {
        summary: `[Mock] ${text.length > 140 ? `${text.slice(0, 137)}...` : text}`,
        abusive,
        suggestedRating,
        reason: abusive
          ? "Contains insulting language."
          : suggestedRating === input.rating
            ? "The text matches the stars given."
            : "The tone of the text differs from the stars given.",
      },
    };
  }

  /** Deterministic: straight substitution, and one flag per missing value. */
  async draftAgreement(input: AgreementDraftInput): Promise<AgreementDraftResult> {
    const missing: string[] = [];
    const text = input.template.replace(/\{\{([a-zA-Z]+)\}\}/g, (whole, key: string) => {
      if (!(key in input.values)) return whole;
      const value = input.values[key];
      if (value === null) {
        missing.push(key);
        return `[MISSING: ${key}]`;
      }
      return value;
    });
    return {
      model: "mock-agreement-drafter",
      usage: {
        inputTokens: 300 + Math.ceil(input.template.length / 4),
        outputTokens: Math.ceil(text.length / 4),
      },
      draft: {
        text,
        flags: missing.map((key) => ({
          kind: "missing" as const,
          message: `[Mock] No value was given for ${key}.`,
        })),
      },
    };
  }
}
