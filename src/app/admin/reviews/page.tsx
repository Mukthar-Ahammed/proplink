import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ActionButton } from "@/components/projects/ActionButton";
import { day } from "@/components/projects/format";
import {
  decideAppealAction,
  moderateAction,
  resolveReportAction,
} from "@/components/reviews/reviewActions";
import { Stars } from "@/components/reviews/StarRating";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { openReviewAppeals } from "@/services/reviews/appeals";
import { moderationQueue } from "@/services/reviews/reviews";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Reviews | PropLink", robots: { index: false } };

const CONTEXT: Record<string, string> = {
  MANDATE: "Landlord → Agent, closed mandate",
  PROJECT: "Project review, sold project",
  PURCHASE: "Buyer → Agent, completed purchase",
};
const note = "w-full rounded-lg border border-line bg-white px-2 py-1 text-sm text-body";

type QueueReview = Awaited<
  ReturnType<typeof moderationQueue>
>["reports"][number]["review"];
type PendingReview = Awaited<ReturnType<typeof moderationQueue>>["pending"][number];

/** ADR-104: the assistant's advice; the Admin's decision confirms or overrides it. */
function AiAdvice({ review }: { review: PendingReview }) {
  if (!review.aiCheckedAt) {
    return (
      <p className="mt-2 text-xs text-muted">AI check: not available for this review.</p>
    );
  }
  return (
    <div
      className={`mt-3 rounded-lg p-3 text-xs ${review.aiAbuse ? "bg-danger/10 text-danger" : "bg-surface text-body"}`}
      data-testid="review-ai-advice"
    >
      <p className="font-semibold">
        AI check (advice only){review.aiAbuse ? " · possible abuse" : ""} · suggests{" "}
        {review.aiSuggestedRating} of 5 (author gave {review.rating})
      </p>
      <p className="mt-1">{review.aiSummary}</p>
      {review.aiReason && <p className="mt-1 text-muted">{review.aiReason}</p>}
    </div>
  );
}

function ReviewSummary({ review }: { review: QueueReview }) {
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        <Stars rating={review.rating} />
        <span className="text-muted">
          {review.reviewer.name ?? "Reviewer"} → {review.subject.name ?? "Subject"} ·{" "}
          {CONTEXT[review.contextType]} · {day(review.createdAt)}
        </span>
      </p>
      <p className="mt-2 whitespace-pre-line text-body">{review.body}</p>
    </>
  );
}

/**
 * Review moderation (Phase 5 Task 4, ADR-054; OD-17 default: Admin publishes
 * before anyone sees a review). Reports on published reviews come here too.
 */
export default async function AdminReviewsPage() {
  const session = await requireAdminPagePermission("REVIEW_MODERATION");
  const actor = {
    profileId: session.user.authUserId,
    legacyUserId: session.user.id,
    role: session.user.role,
  };
  const [{ pending, reports }, appeals] = await Promise.all([
    moderationQueue(actor),
    openReviewAppeals(actor),
  ]);
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Reviews"
        description="Reviews come only from a completed, qualifying interaction and stay hidden until you publish them. Rejecting or hiding needs a reason; every decision is logged."
      />
      <Card>
        <CardTitle>Waiting for a decision ({pending.length})</CardTitle>
        <CardBody>
          {pending.length === 0 ? (
            <p className="text-sm text-muted">Nothing to moderate.</p>
          ) : (
            <ul className="space-y-4" data-testid="review-queue">
              {pending.map((review) => (
                <li key={review.id} className="rounded-lg border border-line p-4 text-sm">
                  <ReviewSummary review={review} />
                  <AiAdvice review={review} />
                  <div className="mt-3 flex flex-wrap items-start gap-3">
                    <ActionButton
                      action={moderateAction}
                      hidden={{ reviewId: review.id, decision: "publish" }}
                      label="Publish"
                    />
                    <ActionButton
                      action={moderateAction}
                      hidden={{ reviewId: review.id, decision: "reject" }}
                      label="Reject"
                      tone="danger"
                    >
                      <input
                        name="note"
                        required
                        className={note}
                        aria-label="Reason for rejecting"
                        placeholder="Reason"
                      />
                    </ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Appeals ({appeals.length})</CardTitle>
        <CardBody>
          {appeals.length === 0 ? (
            <p className="text-sm text-muted">No open appeals.</p>
          ) : (
            <ul className="space-y-4" data-testid="review-appeals">
              {appeals.map((appeal) => {
                const aboutMe = appeal.appellantId === appeal.review.subjectId;
                return (
                  <li
                    key={appeal.id}
                    className="rounded-lg border border-line p-4 text-sm"
                  >
                    <p className="text-muted">
                      {appeal.appellant.name ?? "A member"}{" "}
                      {aboutMe
                        ? "asks to take down a published review about them"
                        : "asks to publish their rejected review"}{" "}
                      · {day(appeal.createdAt)}:{" "}
                      <span className="text-body">{appeal.reason}</span>
                    </p>
                    <p className="mt-2 flex flex-wrap items-center gap-2">
                      <Stars rating={appeal.review.rating} />
                      <span className="text-muted">
                        {appeal.review.reviewer.name ?? "Reviewer"} →{" "}
                        {appeal.review.subject.name ?? "Subject"}
                        {appeal.review.moderationNote
                          ? ` · earlier note: ${appeal.review.moderationNote}`
                          : ""}
                      </span>
                    </p>
                    <p className="mt-2 whitespace-pre-line text-body">
                      {appeal.review.body}
                    </p>
                    {appeal.review.aiSummary && (
                      <p className="mt-2 text-xs text-muted">
                        AI check: {appeal.review.aiAbuse ? "possible abuse; " : ""}
                        suggests {appeal.review.aiSuggestedRating} of 5.{" "}
                        {appeal.review.aiSummary}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap items-start gap-3">
                      <ActionButton
                        action={decideAppealAction}
                        hidden={{ appealId: appeal.id, decision: "uphold" }}
                        label={aboutMe ? "Uphold: hide the review" : "Uphold: publish it"}
                      >
                        <input
                          name="note"
                          required
                          minLength={3}
                          className={note}
                          aria-label="Note for upholding"
                          placeholder="Note (the member sees it)"
                        />
                      </ActionButton>
                      <ActionButton
                        action={decideAppealAction}
                        hidden={{ appealId: appeal.id, decision: "dismiss" }}
                        label="Dismiss"
                        tone="secondary"
                      >
                        <input
                          name="note"
                          required
                          minLength={3}
                          className={note}
                          aria-label="Note for dismissing"
                          placeholder="Note (the member sees it)"
                        />
                      </ActionButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Reported reviews ({reports.length})</CardTitle>
        <CardBody>
          {reports.length === 0 ? (
            <p className="text-sm text-muted">No open reports.</p>
          ) : (
            <ul className="space-y-4" data-testid="review-reports">
              {reports.map((report) => (
                <li key={report.id} className="rounded-lg border border-line p-4 text-sm">
                  <p className="text-muted">
                    Reported by {report.reporter.name ?? "a member"} on{" "}
                    {day(report.createdAt)}:{" "}
                    <span className="text-body">{report.reason}</span>
                  </p>
                  <div className="mt-2">
                    <ReviewSummary review={report.review} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-start gap-3">
                    <ActionButton
                      action={resolveReportAction}
                      hidden={{ reportId: report.id, hide: "true" }}
                      label="Hide the review"
                      tone="danger"
                    >
                      <input
                        name="note"
                        className={note}
                        aria-label="Reason for hiding"
                        placeholder="Reason (defaults to the report)"
                      />
                    </ActionButton>
                    <ActionButton
                      action={resolveReportAction}
                      hidden={{ reportId: report.id, hide: "false" }}
                      label="Keep it published"
                      tone="secondary"
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
