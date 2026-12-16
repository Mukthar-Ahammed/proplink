# ADR-103: The Co-Investor competition

- **Status:** Accepted (2026-12-15)
- **Source:** Developer Brief v3.0 §4 step 9 "Co-Investors make offers (amount + profit share); AI ranks; fills target top-down", §7 scoring, §8 (Confirmed)

## Context

Before this change, once the Lead had pledged, any KYC-approved investor
could pledge directly, first come, first served (ADR-088). The brief instead
asks for sealed offers: each Co-Investor names an amount and the profit share
they want, the offers are ranked, and the best ones fill the target from the
top.

## Decision

- **Scope.** The rule applies to projects whose Lead won the Lead
  competition (a CONFIRMED lead proposal, ADR-097). Projects with a legacy
  nominated Lead keep direct pledges.
- **Rounds** (`co_investor_rounds`, migration 20261216000000):
  - A round opens once the project is raising and the Lead has pledged. It
    runs for the `coInvestorHours` platform setting, and people who showed
    interest in the project are told it has opened.
  - One live round per project. If no offer arrives, or the Lead has not
    pledged, the round is extended, never shortened.
  - If the project stops raising, the round fails.
  - An hourly job (`/api/jobs/co-investor-rounds`) decides rounds, and page
    views decide them too.
- **Offers** (`co_investor_offers`):
  - Each offer has an amount and the profit share asked (basis points). Proof
    of funds is optional.
  - Offers are sealed: others see only the count and the amount still needed.
  - An offer can be changed or withdrawn while the round is open.
  - The Lead cannot make an offer.
  - The amount can't be more than the amount still needed. It must be at
    least the project minimum, or the remainder if that is smaller.
- **Ranking.** The deterministic scoring engine ranks offers on amount, a
  lower profit share asked, reviews and checked proof of funds (`CO_INVESTOR`
  weights). The brief says "AI ranks"; using the engine instead is the
  recorded deviation (OD-16). Each offerer sees their own rank and score
  breakdown.
- **Fill.** At close, offers fill the target from the top. The last accepted
  offer may be part-filled. Each accepted offer becomes a pledge in the same
  transaction (the database checks that the pledge matches the offer). If a
  gap remains, a new round opens. The project row is locked while the round is
  decided, so two deciders running at once decide it only once.
- **Proof of funds** is checked by an Admin with VERIFICATION. Rounds don't
  wait for it. Approved proof scores 100; anything else scores nothing.
- **Admin removal.** An Admin with PROJECT_OVERSIGHT can remove an obvious
  problem, with a reason of at least 10 characters. Removing an accepted
  offer cancels its unsigned pledge, and a new round opens for the gap.
- **Privacy.** The Lead sees the accepted offers without names (ADR-079).
- **Database.** Guards enforce the round and offer transitions. The pledge
  guard refuses a direct non-Lead pledge on a competition project.

## Consequences

- Co-Investors on competition projects join only by offer. The service
  returns 409 for direct pledges, and the database refuses them.
- The profit share asked is recorded on the offer. Agreement shares are still
  set by the Solicitor (ADR-101).
- The Co-Investor weights stay the defaults until the owner sets them (§15).
