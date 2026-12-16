# ADR-104: Reputation: reviews for every pair, AI help, complaints, badges, leaderboards

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §2 and §10 (reviews, AI review help,
  badges; badges and perks are marked Proposed there), §5 (achievements,
  expected versus actual), §7 (upheld complaints rank lower; leaderboards)

## Context

Before this change reviews covered three pairs only (Landlord → Agent,
investors → Agent, Buyer → Agent, ADR-054), an Admin moderated them with no
help, and nobody could appeal. Cases had no outcome, so the "upheld
complaint" penalty of ADR-097 was never applied (OD-60). There were no
badges, no leaderboards and no achievements panel.

## Decision

- **Reviews for every project pair.** Once a project is sold:
  - the Agent reviews the Lead, the Co-Investors and the Solicitor;
  - the Lead reviews the Agent and the Solicitor;
  - a Co-Investor reviews the Agent, the Lead and the Solicitor;
  - the Solicitor reviews the Agent, the Lead and the Co-Investors.
    Landlord → Agent (closed mandate) and Buyer → Agent (completed purchase)
    are unchanged. "Co-Investor" means a binding pledge; "Solicitor" means the
    project's Solicitor who served (active or closed). The database function
    `proplink_review_eligible` holds the same matrix.
- **Requested automatically.** When the sale is confirmed, everyone on the
  project gets one email pointing at `/account/reviews`
  (`requestProjectReviews`, once per person and project).
- **Privacy.** A reviewer never sees an investor's name: the Lead shows as
  "Lead Investor" and a Co-Investor by the project alias (ADR-079).
- **AI review help.** When a review is written, the AI service records a
  summary, an abuse flag and a suggested score (`assessReview`, with a mock
  provider). It is advice: the Admin's publish or reject decision confirms
  or overrides it, and the author's stars never change. It is written once
  (database guard). With no provider, no budget or a failure, the review is
  simply unchecked and moderation goes on as before.
- **One appeal per review.** The member a published review is about can ask
  for it to be taken down. The author of a rejected review can ask for it to
  be published. A review moderator decides once, with a note: upheld hides
  the published review or publishes the rejected one; dismissed changes
  nothing. The database checks who may appeal and who decides.
- **Complaints.** A case about a member must be resolved as UPHELD or
  NOT_UPHELD (`cases.outcome`). An upheld complaint counts for the
  `complaints.penaltyDays` setting (default 365):
  - the member ranks behind every clean entry in all four competitions
    (`applyPenalties`, just before scoring);
  - they lose Top Rated and Fast Finisher and are left off the leaderboards.
    Reopening the case clears the outcome and the penalty.
- **Badges** (`member_badges`), computed by the server from system data:
  - milestones for completed projects (default 1, 5, 10, 25);
  - Fast Finisher: projects sold within the Lead's planned timeline;
  - Top Rated: average and number of reviews at the thresholds;
  - Monthly Top: a top place on last month's board.
    A daily job (`/api/jobs/badges`) awards what now holds and revokes what no
    longer does. Rows are never deleted or edited; a revoked badge that is
    earned again is a new row. Thresholds are platform settings.
- **Leaderboards** (`/leaderboards`, public): monthly, for Agents,
  Solicitors and Lead Investors, by projects whose sale was confirmed that
  month, then rating. They never show an email or phone number. A Lead shows
  by anonymous platform ID, or as "Private investor" if the profile is
  private.
- **Subscriber perks**, both off by default (settings):
  - `perks.earlyNoticeHours`: paying subscribers hear of a new Co-Investor
    round at once, everyone else that many hours later;
  - `perks.featuredProfiles`: "Featured" on a paying subscriber's public
    profile.
- **Dashboards.** An Achievements panel on every role's home (completed
  projects, badges, rating, board rank). Co-Investors also see expected
  versus actual returns: the forecast is labelled and shows only when
  `FINANCIAL_PROMOTIONS_REVIEWED` is true (OD-07); the actual figure comes
  from the settlement ledger.

## Consequences

- OD-60 is built with these defaults, for the owner to confirm: any Admin
  who can resolve the case decides whether it is upheld; the penalty lasts
  365 days; a penalised entry ranks last rather than losing points.
- Early notice covers Co-Investor rounds only. Agent, Lead and Solicitor
  rounds have no announcement email to delay yet.
- Fast Finisher needs the Lead's planned timeline, so only projects with a
  competition Lead (ADR-097) count towards it.
- Migration `20261217000000_reputation` is additive. Its rollback refuses to
  run while appeals, badges, case outcomes or AI checks exist.
