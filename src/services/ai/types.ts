import { z } from "zod";

/**
 * Listing-assistant contract (Phase 2 Task 2, ADR-036). The AI only writes
 * text for the Landlord to review; it never calls tools or reads data.
 */

/** What the Landlord typed: short answers and keywords, already cleaned. */
export interface ListingAssistantInput {
  propertyKind: "PROPERTY" | "LAND" | null;
  propertyType: string;
  location: string;
  condition: string;
  defects: string;
  requiredWork: string;
  desiredOutcome: "REFURBISHMENT" | "DEVELOPMENT_JV" | null;
  extra: string;
}

/** Output limits match the landlord_listings column limits. */
export const DRAFT_LIMITS = {
  description: 5000,
  defects: 3000,
  requiredWork: 3000,
} as const;

/** Shape the model must return (also the structured-output schema). */
export const listingDraftSchema = z.object({
  description: z.string(),
  defects: z.string(),
  requiredWork: z.string(),
});

export type ListingDraft = z.infer<typeof listingDraftSchema>;

export interface AiUsageCount {
  inputTokens: number;
  outputTokens: number;
}

export interface ListingDraftResult {
  draft: ListingDraft;
  usage: AiUsageCount;
  model: string;
}

/**
 * Review assistant (ADR-104; Brief §2, §10): a summary, an abuse flag and a
 * suggested score for the Admin moderating a review. Advice only: the Admin
 * decides, and the author's own stars are never changed.
 */
export interface ReviewAssessInput {
  rating: number;
  body: string;
  /** Who is being reviewed, e.g. "Agent" or "Solicitor". */
  subjectRole: string;
}

export const REVIEW_ASSESSMENT_LIMITS = { summary: 300, reason: 300 } as const;

export const reviewAssessmentSchema = z.object({
  summary: z.string(),
  abusive: z.boolean(),
  suggestedRating: z.number().int().min(1).max(5),
  reason: z.string(),
});

export type ReviewAssessment = z.infer<typeof reviewAssessmentSchema>;

export interface ReviewAssessmentResult {
  assessment: ReviewAssessment;
  usage: AiUsageCount;
  model: string;
}

/**
 * Agreement drafting (ADR-106; Brief v3.0 §9). The provider fills a template
 * from the project's figures and says what looks missing or inconsistent.
 * It is given no names: party names are tokens it must leave untouched. The
 * Solicitor edits and approves the result; nothing the model writes is
 * trusted as a figure (see unknownAmounts).
 */
export interface AgreementDraftInput {
  templateTitle: string;
  /** Template text with {{placeholder}} and {{name:PARTY}} tokens. */
  template: string;
  /** Placeholder values from the project's records; null = not on record. */
  values: Record<string, string | null>;
}

export const AGREEMENT_DRAFT_LIMITS = { text: 40000, flags: 12, flag: 300 } as const;
export const AGREEMENT_DRAFT_MAX_OUTPUT_TOKENS = 12000;

export const agreementDraftSchema = z.object({
  text: z.string(),
  flags: z.array(
    z.object({
      kind: z.enum(["missing", "inconsistent", "check"]),
      message: z.string(),
    }),
  ),
});

export type AgreementDraftOutput = z.infer<typeof agreementDraftSchema>;

export interface AgreementDraftResult {
  draft: AgreementDraftOutput;
  usage: AiUsageCount;
  model: string;
}

export interface AiProvider {
  readonly name: "mock" | "anthropic";
  readonly model: string;
  /** Largest number of output tokens one call may use. */
  readonly maxOutputTokens: number;
  draftListing(input: ListingAssistantInput): Promise<ListingDraftResult>;
  /** Optional: providers without it simply skip the review check. */
  assessReview?(input: ReviewAssessInput): Promise<ReviewAssessmentResult>;
  /** Optional: without it a draft is filled from the records alone. */
  draftAgreement?(input: AgreementDraftInput): Promise<AgreementDraftResult>;
}

/** The provider declined or failed; nothing usable came back. */
export class AiUnavailableError extends Error {
  constructor(
    readonly reason: "refused" | "invalid_output" | "provider_error" | "truncated",
    /** Tokens the failed call still used, when the provider reported them. */
    readonly usage?: AiUsageCount,
  ) {
    super(`AI provider unavailable: ${reason}`);
    this.name = "AiUnavailableError";
  }
}
