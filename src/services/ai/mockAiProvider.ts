import { createHash } from "node:crypto";

import { encodePng, type RgbImage } from "@/lib/png";
import type {
  AgreementDraftInput,
  AgreementDraftResult,
  AiProvider,
  IllustrationInput,
  IllustrationResult,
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

/** Budget units the mock charges for one picture. */
export const MOCK_ILLUSTRATION_COST = 3000;

function drawMockHouse(width: number, height: number, seed: Uint8Array): RgbImage {
  const pixels = new Uint8Array(width * height * 3);
  const wall = [180 + (seed[0] % 60), 150 + (seed[1] % 70), 120 + (seed[2] % 80)];
  const door = [40 + (seed[3] % 120), 60 + (seed[4] % 100), 90 + (seed[5] % 120)];
  const set = (x: number, y: number, rgb: number[]) =>
    pixels.set(rgb, (y * width + x) * 3);
  const ground = Math.round(height * 0.78);
  const left = Math.round(width * 0.25);
  const right = Math.round(width * 0.75);
  const eaves = Math.round(height * 0.42);
  const ridge = Math.round(height * 0.2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (y >= ground) {
        set(x, y, [70, 140 + ((x + y) % 7), 70]);
        continue;
      }
      let rgb = [150 + Math.round((y / ground) * 80), 200, 245];
      const half = (right - left) / 2 + 20;
      const centre = (left + right) / 2;
      if (y >= ridge && y < eaves) {
        const reach = ((y - ridge) / (eaves - ridge)) * half;
        if (Math.abs(x - centre) <= reach) rgb = [120, 60, 50];
      }
      if (y >= eaves && x >= left && x < right) {
        rgb = wall;
        const doorLeft = centre - width * 0.04;
        if (x >= doorLeft && x < centre + width * 0.04 && y >= ground - height * 0.18) {
          rgb = door;
        }
        for (const wx of [left + width * 0.05, right - width * 0.15]) {
          if (
            x >= wx &&
            x < wx + width * 0.1 &&
            y >= eaves + height * 0.06 &&
            y < eaves + height * 0.16
          ) {
            rgb = [210, 235, 250];
          }
        }
      }
      set(x, y, rgb);
    }
  }
  return { width, height, pixels };
}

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

  /**
   * Deterministic: a plain drawing of a tidy house, its colours picked from
   * the brief and the photo, so tests can tell two pictures apart. It does
   * not look at the photo's contents.
   */
  async illustrateRenovation(input: IllustrationInput): Promise<IllustrationResult> {
    const seed = createHash("sha256").update(input.photo).update(input.brief).digest();
    return {
      model: "mock-illustrator",
      usage: { inputTokens: 0, outputTokens: MOCK_ILLUSTRATION_COST },
      png: encodePng(drawMockHouse(640, 480, seed)),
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
