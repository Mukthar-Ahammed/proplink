# ADR-105: Booked calls and contact-detail detection in chat

- **Status:** Accepted (2026-12-15). The live call provider is still open
  (OD-62).
- **Source:** Developer Brief v3.0 §9 (calls are Confirmed; contact-detail
  detection is Proposed there), §12 (estimate for calls), §14 (recording
  needs legal review)

## Context

Members could chat one-to-one but had no way to talk. The brief asks for
calls that are booked, never dialled, with no phone numbers shown, a join
window, a monthly limit per tier and a written summary when a call produces
a decision. It also proposes detecting phone numbers and email addresses
typed in chat.

## Decision

### Calls live inside a chat

- A call belongs to a one-to-one chat thread (`chat_calls`, migration
  20261218000000). The chat's rules therefore decide who may call whom: the
  pair matrix, Admin authorisation and subscriptions.
- **Booking.** One person asks for a time (15, 30, 45 or 60 minutes). The
  other accepts, proposes another time or declines. Whoever proposed the
  current time waits for the other to answer.
  - No instant dialling: a time is at least 15 minutes ahead, at most 60 days.
  - One open request per chat, and no new request while a call is booked.
  - Either person can cancel a booked call until someone has joined.
- **Join window.** The join link is issued only from 5 minutes before to 15
  minutes after the agreed time, only for a booked call, and only while the
  chat is open. The server checks this each time a link is issued.
- **Monthly limit.** `callsPerMonth` in the platform settings, per tier
  (Agent, Lead Investor, Co-Investor, Solicitor).
  - A call counts only when both people joined, in the UTC calendar month of
    its start. A missed call costs nothing.
  - Asking, accepting and joining are all refused once the allowance is used.
    Rejoining a call that already counts is allowed.
  - Landlords and Buyers pay nothing and have no limit of their own; the
    other person's limit applies.
  - An Investor's tier follows their subscription (Lead or Co-Investor).
- **No recording.** The provider interface has no recording method, and the
  screens offer none. This is the recorded deviation from the brief, which
  allows recording when both agree; it waits for the legal review (§14).
- **Decision summary.** After a call that both joined, either person says
  once whether it produced a decision. If it did, the Solicitor (in a
  Solicitor chat) or the person who asked for the call (in any other chat)
  writes a summary, which is posted to the chat as an ordinary message and
  linked to the call.
- **Privacy.** No phone number or email is shown anywhere. Emails about
  calls give the time and a link, never a name. The name passed to the room
  is the label the other person already sees in the chat, so Lead and
  Co-Investor chats stay anonymous (ADR-079).
- **Records.** Call rows are never deleted. A database guard enforces the
  status moves, the fixed time after an answer, one recorded join each, and
  the decision and summary rules.
- **Notifications.** New event `chat.call` (email on by default). Solicitors
  were missing from the chat notification roles since ADR-100 and are added.

### Provider

Calls are consumed through `CallProvider` (`createRoom`, `joinLink`) with a
mock, like every other provider. `CALLS_PROVIDER` is `mock` in development
and `disabled` in production; production refuses the mock, so booked calls
stay hidden there until a provider is chosen.

Comparison, from the providers' public pages in December 2026 (prices change;
confirm before signing):

| Provider      | Cost (video, per participant minute)           | UK / EU data                                                                                                                      | Recording                           |
| ------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| LiveKit Cloud | Included minutes per plan, then about $0.0005  | EU (Frankfurt) data region chosen when the project is created; pinning media to a region needs the Scale plan; can be self-hosted | Separate service, off unless called |
| Daily         | About $0.004 after 10,000 free minutes a month | No EU residency option found on its public pages; ask in writing                                                                  | Off unless started; billed extra    |
| Twilio Video  | $0.004                                         | Not confirmed from its public pages                                                                                               | Off unless started; billed extra    |

At the brief's scale (a few 30-minute, two-person calls per member a month)
cost is small on all three; a thousand calls a month is about 60,000
participant minutes. **Recommendation: LiveKit**, for the EU data region and
because it can be self-hosted in the UK later without changing the app. The
owner decides (OD-62). The adapter must create rooms with recording off.

### Contact details typed in chat

- `detectContactDetails` (pure, `src/lib/contactDetails.ts`) finds UK and
  international phone numbers, spaced-out and spelled-out digits, and email
  addresses including "name (at) domain (dot) com" forms.
- **Warn, log, never block.** The chat window warns before sending, with
  "Edit message" and "Send anyway". The server logs counts per message
  (`chat_contact_flags`, append-only); the message is delivered unchanged.
  Admins see the log on `/admin/chats`, and a warning beside a held first
  message that contains contact details.
- **False positives.** The agreed rate is zero on the benign samples in
  `tests/unit/contact-details.test.ts` (prices, dates, times, postcodes,
  title and invoice numbers, website addresses). A misjudged real message is
  added to that file.
- Profiles already show no email or phone (ADR-032), so nothing was removed.

### Chat rules checked (task 8)

- Sent messages cannot be edited or deleted (database guard, ADR-043).
- The attachment size cap is the Admin upload setting (100 MB by default).
- "File types unrestricted": already true. Any type is accepted; a file whose
  bytes contradict a type we can recognise is refused, and every file is
  scanned for malware. Scanning stays.

## Consequences

- Until OD-62 is settled, calls work end to end only with the mock room,
  which shows a page with no video.
- Contact details are never shown after signing either; the brief allows
  that "if at all", and the default here is never.
- Web push is ADR-107; AI drafting for Solicitors is ADR-106.
