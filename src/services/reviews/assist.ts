import "server-only";

import { getServerEnv } from "@/env";
import { db } from "@/lib/db";
import { reserveAiBudget, settleAiBudget } from "@/services/ai/budget";
import {
  AiUnavailableError,
  getAiProvider,
  REVIEW_ASSESSMENT_LIMITS,
} from "@/services/ai";

/**
 * AI review assistance (ADR-104; Brief §2, §10). When a review is written,
 * the AI service gives the moderating Admin a summary, an abuse flag and a
 * suggested score. It is advice only: the Admin's publish or reject decision
 * confirms or overrides it, and the author's stars never change. Best
 * effort: no provider, no budget or a failure leaves the review unchecked,
 * and moderation goes on as before. Written once (database guard).
 */

export const FEATURE = "review_assistant";

const ROLE_LABEL: Record<string, string> = {
  AGENT: "Agent",
  INVESTOR: "Investor",
  SOLICITOR: "Solicitor",
  LANDLORD: "Landlord",
  BUYER: "Buyer",
};

const clip = (text: string, max: number) =>
  text.replace(/\s+/g, " ").trim().slice(0, max);

export type AssistOutcome = "checked" | "skipped" | "unavailable";

export async function assessReview(reviewId: string): Promise<AssistOutcome> {
  const review = await db.review.findUnique({
    where: { id: reviewId },
    select: {
      id: true,
      reviewerId: true,
      rating: true,
      body: true,
      aiCheckedAt: true,
      subject: { select: { role: true } },
    },
  });
  if (!review || review.aiCheckedAt) return "skipped";
  let provider;
  try {
    provider = getAiProvider();
  } catch {
    return "skipped";
  }
  if (!provider?.assessReview) return "skipped";

  const env = getServerEnv();
  const reservation = await reserveAiBudget(
    {
      profileId: review.reviewerId,
      feature: FEATURE,
      provider: provider.name,
      model: provider.model,
      reservedTokens: Math.ceil(review.body.length / 3) + 400 + provider.maxOutputTokens,
    },
    {
      perUserDaily: env.AI_DAILY_TOKEN_BUDGET_PER_USER,
      globalDaily: env.AI_GLOBAL_DAILY_BUDGET,
    },
  );
  if (!reservation.ok) {
    console.info(
      JSON.stringify({ event: "review_assist.budget", scope: reservation.scope }),
    );
    return "skipped";
  }
  try {
    const result = await provider.assessReview({
      rating: review.rating,
      body: review.body,
      subjectRole: ROLE_LABEL[review.subject.role] ?? "Member",
    });
    await settleAiBudget(reservation.id, {
      status: "COMPLETED",
      usage: result.usage,
      model: result.model,
    });
    const { assessment } = result;
    await db.review.updateMany({
      where: { id: review.id, aiCheckedAt: null },
      data: {
        aiSummary: clip(assessment.summary, REVIEW_ASSESSMENT_LIMITS.summary) || "—",
        aiAbuse: assessment.abusive,
        aiSuggestedRating: Math.min(
          5,
          Math.max(1, Math.round(assessment.suggestedRating)),
        ),
        aiReason: clip(assessment.reason, REVIEW_ASSESSMENT_LIMITS.reason) || null,
        aiCheckedAt: new Date(),
      },
    });
    console.info(
      JSON.stringify({
        event: "review_assist.checked",
        reviewId: review.id,
        abusive: assessment.abusive,
      }),
    );
    return "checked";
  } catch (error) {
    const usage = error instanceof AiUnavailableError ? error.usage : undefined;
    await settleAiBudget(reservation.id, { status: "FAILED", usage });
    console.info(
      JSON.stringify({
        event: "review_assist.unavailable",
        reviewId: review.id,
        reason: error instanceof AiUnavailableError ? error.reason : "error",
      }),
    );
    return "unavailable";
  }
}
