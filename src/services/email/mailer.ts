import "server-only";

import { getServerEnv } from "@/env";
import { saveToOutbox } from "@/services/email/devOutbox";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

// The environment is read on first use, not at import: `next build` imports
// every route while collecting page data, and a module-level parse there
// fails the build when production keys are absent (they are checked at
// runtime instead, where they matter).
function emailFrom(): string {
  return getServerEnv().EMAIL_FROM ?? "PropLink UK <onboarding@resend.dev>";
}

class ResendMailer implements Mailer {
  constructor(private apiKey: string) {}

  async send(mail: Mail): Promise<void> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: emailFrom(),
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`Resend API error ${res.status}`);
    }
  }
}

class MockMailer implements Mailer {
  async send(mail: Mail): Promise<void> {
    console.info(
      JSON.stringify({
        event: "email.mock_delivery",
        subjectLength: mail.subject.length,
        textLength: mail.text.length,
        hasHtml: Boolean(mail.html),
      }),
    );
    // TEMPORARY until Resend is configured: keep the email readable at
    // /dev/mail (development only; never in production).
    await saveToOutbox(mail);
  }
}

function createMailer(): Mailer {
  const env = getServerEnv();
  if (env.EMAIL_PROVIDER === "resend") {
    if (!env.RESEND_API_KEY) {
      throw new Error("RESEND_API_KEY is required for the Resend email provider");
    }
    return new ResendMailer(env.RESEND_API_KEY);
  }
  return new MockMailer();
}

let cachedMailer: Mailer | undefined;

/** Created on the first send, so importing this module never reads the environment. */
export const mailer: Mailer = {
  send(mail) {
    cachedMailer ??= createMailer();
    return cachedMailer.send(mail);
  },
};

function baseUrl(): string {
  return getServerEnv().APP_ORIGIN ?? "http://localhost:3000";
}

export async function sendVerificationEmail(to: string, token: string) {
  const url = `${baseUrl()}/verify-email?token=${token}`;
  await mailer.send({
    to,
    subject: "Verify your PropLink UK email",
    text: `Welcome to PropLink UK.\n\nVerify your email address by opening this link (valid 24 hours):\n${url}\n\nIf you did not create this account, ignore this email.`,
  });
}

export async function sendPasswordResetEmail(to: string, token: string) {
  const url = `${baseUrl()}/reset-password?token=${token}`;
  await mailer.send({
    to,
    subject: "Reset your PropLink UK password",
    text: `A password reset was requested for this address.\n\nSet a new password here (link valid 1 hour):\n${url}\n\nIf this wasn't you, ignore this email — your password is unchanged.`,
  });
}

// Task 2.3 — admin moderation notifications.

export async function sendListingApprovedEmail(to: string, listingTitle: string) {
  await mailer.send({
    to,
    subject: `Your listing "${listingTitle}" is now live on PropLink UK`,
    text: `Good news — your listing "${listingTitle}" has been approved and is now live on PropLink UK.`,
  });
}

export async function sendListingRejectedEmail(
  to: string,
  listingTitle: string,
  reason: string,
) {
  await mailer.send({
    to,
    subject: `Your listing "${listingTitle}" needs changes before it can go live`,
    text: `Your listing "${listingTitle}" was reviewed and could not be approved as submitted.\n\nReason: ${reason}\n\nPlease make the requested changes and resubmit it for review from your agent portal.`,
  });
}

// Phase 2 Task 3 — Admin review decisions on a Landlord's private listing.
// The listing stays private either way; only verified Agents see approved ones.

export async function sendLandlordListingApprovedEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `Your property "${params.listingTitle}" passed review`,
    text: `Good news: PropLink has reviewed "${params.listingTitle}" and approved it.\n\nVerified agents can now see it and send you proposals. It stays private: it never appears in public search.\n\nView it: ${baseUrl()}/landlord/listings/${params.listingId}`,
  });
}

export async function sendLandlordListingRejectedEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
  reason: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `Your property "${params.listingTitle}" needs changes`,
    text: `PropLink reviewed "${params.listingTitle}" and could not approve it yet.\n\nWhat to change: ${params.reason}\n\nEdit it and submit it again: ${baseUrl()}/landlord/listings/${params.listingId}`,
  });
}

// Phase 2 Task 5 — Agent proposals and their Q&A. No personal details or
// figures in the email; the reader signs in to see them.

export async function sendNewProposalEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `New agent proposal for "${params.listingTitle}"`,
    text: `A verified agent sent a proposal for "${params.listingTitle}".\n\nCompare proposals side by side and ask questions: ${baseUrl()}/landlord/listings/${params.listingId}/proposals`,
  });
}

export async function sendProposalQuestionEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `The landlord asked about your proposal for "${params.listingTitle}"`,
    text: `The landlord has a question about your proposal for "${params.listingTitle}".\n\nAnswer it here: ${baseUrl()}/agent/marketplace/${params.listingId}`,
  });
}

export async function sendProposalAnswerEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `An agent answered your question about "${params.listingTitle}"`,
    text: `An agent answered your question about their proposal for "${params.listingTitle}".\n\nRead it: ${baseUrl()}/landlord/listings/${params.listingId}/proposals`,
  });
}

// Phase 2 Task 6 — exclusive mandates. One plain notice per event; the
// reader signs in for the details.

export type MandateNotice =
  | "offered"
  | "accepted"
  | "declined"
  | "offer_withdrawn"
  | "terminated"
  | "closed"
  | "proposal_declined"
  | "ending_soon"
  | "expired";

const MANDATE_COPY: Record<MandateNotice, { subject: string; body: string }> = {
  offered: {
    subject: "A landlord chose you for an exclusive mandate",
    body: "A landlord chose your proposal for an exclusive mandate. Accept or decline it in your Agent portal.",
  },
  accepted: {
    subject: "Your agent accepted the mandate",
    body: "The agent you chose accepted the exclusive mandate. It is now active.",
  },
  declined: {
    subject: "Your agent declined the mandate",
    body: "The agent you chose declined the mandate. You can choose another proposal.",
  },
  offer_withdrawn: {
    subject: "A landlord withdrew their mandate offer",
    body: "The landlord withdrew the mandate they offered you.",
  },
  terminated: {
    subject: "A mandate was terminated",
    body: "An exclusive mandate you are part of was terminated. The reason is in your portal.",
  },
  proposal_declined: {
    subject: "A landlord declined your proposal",
    body: "The landlord compared proposals and declined yours.",
  },
  closed: {
    subject: "A mandate was closed",
    body: "The landlord closed the mandate at the end of the agreed contract.",
  },
  // OD-28: mandates end automatically at the agreed end date.
  ending_soon: {
    subject: "A mandate ends in 7 days",
    body: "An exclusive mandate you are part of reaches the end of its agreed contract period in 7 days. To renew, the landlord can choose the same agent again after it ends.",
  },
  expired: {
    subject: "A mandate ended",
    body: "An exclusive mandate you are part of reached the end of its agreed contract period and ended. The listing is back in the private pool.",
  },
};

export async function sendMandateEmail(params: {
  to: string;
  notice: MandateNotice;
  listingTitle: string;
  path: string;
}) {
  const copy = MANDATE_COPY[params.notice];
  await mailer.send({
    to: params.to,
    subject: `${copy.subject}: "${params.listingTitle}"`,
    text: `${copy.body}\n\n"${params.listingTitle}": ${baseUrl()}${params.path}`,
  });
}

// ADR-084 — site visits. No address, names or times in the email (emails get
// forwarded); the reader signs in to see the details.

export type SiteVisitNotice =
  | "requested"
  | "confirmed"
  | "declined"
  | "cancelled_by_agent"
  | "cancelled_by_landlord"
  | "completed"
  | "disputed_upheld"
  | "disputed_rejected"
  | "reminder";

const SITE_VISIT_COPY: Record<SiteVisitNotice, { subject: string; body: string }> = {
  requested: {
    subject: "An agent asked to visit your property",
    body: "A verified agent would like to visit your property and has suggested some times. Accept one, or decline.",
  },
  confirmed: {
    subject: "Your visit is confirmed",
    body: "The landlord accepted your visit. The full address, time and any access notes are on the listing page.",
  },
  declined: {
    subject: "Your visit request was declined",
    body: "The landlord declined your visit request.",
  },
  cancelled_by_agent: {
    subject: "An agent cancelled their visit",
    body: "The agent cancelled their visit to your property.",
  },
  cancelled_by_landlord: {
    subject: "A visit was cancelled",
    body: "The visit was cancelled. You no longer have access to the full address.",
  },
  completed: {
    subject: "An agent marked their visit as done",
    body: "The agent says they visited your property. If the visit did not happen, you can tell PropLink from the listing page.",
  },
  disputed_upheld: {
    subject: "PropLink decided a visit dispute",
    body: "PropLink reviewed the visit and found it did not take place.",
  },
  disputed_rejected: {
    subject: "PropLink decided a visit dispute",
    body: "PropLink reviewed the visit and found it took place.",
  },
  reminder: {
    subject: "Reminder: a property visit is coming up",
    body: "A property visit is booked within the next day. Check the time and access notes on PropLink.",
  },
};

export async function sendSiteVisitEmail(params: {
  to: string;
  notice: SiteVisitNotice;
  listingTitle: string;
  path: string;
}) {
  const copy = SITE_VISIT_COPY[params.notice];
  await mailer.send({
    to: params.to,
    subject: `${copy.subject}: "${params.listingTitle}"`,
    text: `${copy.body}\n\n"${params.listingTitle}": ${baseUrl()}${params.path}`,
  });
}

// ADR-085 — an Agent submitted or updated their property report.

export async function sendAgentReportEmail(params: {
  to: string;
  updated: boolean;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: params.updated
      ? `An agent updated their report on "${params.listingTitle}"`
      : `An agent sent their property report for "${params.listingTitle}"`,
    text: `${
      params.updated
        ? "An agent updated their report on your property."
        : "An agent visited your property and sent their detailed report."
    }\n\nRead it: ${baseUrl()}/landlord/listings/${params.listingId}?tab=reports`,
  });
}

// ADR-093 — the Landlord agreed the mandated Agent's proposed price.

export async function sendPriceAgreedEmail(params: {
  to: string;
  listingTitle: string;
  priceGBP: bigint;
}) {
  const pounds = `£${(params.priceGBP / BigInt(100)).toLocaleString("en-GB")}`;
  await mailer.send({
    to: params.to,
    subject: `The landlord agreed the price for "${params.listingTitle}"`,
    text: `The landlord agreed ${pounds} as the price for "${params.listingTitle}". Once your report's future vision is complete you can publish the project to investors.\n\nYour projects: ${baseUrl()}/agent/projects`,
  });
}

// ADR-110 — an agent competition round (ADR-092) was scored, and the
// Landlord shortlisted an Agent. Never another agent's figures.

export async function sendRoundScoredLandlordEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
  offers: number;
}) {
  const agents = params.offers === 1 ? "1 agent" : `${params.offers} agents`;
  await mailer.send({
    to: params.to,
    subject: `Offers on "${params.listingTitle}" are scored`,
    text: `Offers on "${params.listingTitle}" have closed: ${agents} offered. Each offer now has a score out of 100. Shortlist up to three agents for a free valuation visit, then choose one.\n\nSee the scores: ${baseUrl()}/landlord/listings/${params.listingId}/proposals`,
  });
}

export async function sendRoundScoredAgentEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
  rank: number;
  entries: number;
  total: number;
}) {
  await mailer.send({
    to: params.to,
    subject: `Your offer on "${params.listingTitle}" is scored`,
    text: `Offers on "${params.listingTitle}" have closed. Your offer scored ${params.total} out of 100 and ranked ${params.rank} of ${params.entries}. The landlord now shortlists up to three agents for a visit; we will email you if you are one of them.\n\nYour score and how it was worked out: ${baseUrl()}/agent/marketplace/${params.listingId}\nAll your results, and asking for a review: ${baseUrl()}/account/results`,
  });
}

export async function sendShortlistedEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `You are shortlisted for "${params.listingTitle}"`,
    text: `The landlord shortlisted you for a free valuation visit to "${params.listingTitle}". Request a visit and suggest some times; the full address reaches you once the landlord accepts.\n\nRequest a visit: ${baseUrl()}/agent/marketplace/${params.listingId}?tab=visit`,
  });
}

export async function sendRoundReviewedEmail(params: {
  to: string;
  listingTitle: string;
  listingId: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `PropLink reviewed the scores on "${params.listingTitle}"`,
    text: `PropLink reviewed the agent scores on "${params.listingTitle}" and changed which agent it ranks first. The agent is marked on your listing. The choice of agent is still yours.\n\nSee the scores: ${baseUrl()}/landlord/listings/${params.listingId}/proposals`,
  });
}

// ADR-095 — the Solicitor's application and fee schedule. Email is for
// notifications only (Brief v3.0 §6): no documents, a link back to the app.

const SOLICITOR_APPLICATION_SUBJECTS = {
  received: "We received your PropLink solicitor application",
  approved: "Your PropLink solicitor application is approved",
  changes: "Your PropLink solicitor application needs changes",
  rejected: "Your PropLink solicitor application",
  fees_approved: "Your updated fee schedule is approved",
  fees_rejected: "Your updated fee schedule needs changes",
} as const;

export async function sendSolicitorApplicationEmail(params: {
  to: string;
  outcome: keyof typeof SOLICITOR_APPLICATION_SUBJECTS;
  note?: string | null;
}) {
  const body = {
    received:
      "Thank you. PropLink will check your firm details, documents and fee schedule and let you know.",
    approved:
      "Your application is approved. Subscribe from your dashboard to be invited to bid on projects.",
    changes:
      "Please make the changes below in the app and send your application again. Please don't send documents by email.",
    rejected: "We are unable to approve your application.",
    fees_approved:
      "Your updated fee schedule is approved and now published on your profile.",
    fees_rejected:
      "Your updated fee schedule was not approved. Your previous schedule stays published.",
  }[params.outcome];
  const note = params.note ? `\n\nPropLink's note: ${params.note}` : "";
  await mailer.send({
    to: params.to,
    subject: SOLICITOR_APPLICATION_SUBJECTS[params.outcome],
    text: `${body}${note}\n\nYour application: ${baseUrl()}/solicitor/application`,
  });
}

export async function sendSolicitorSupportReplyEmail(params: { to: string }) {
  await mailer.send({
    to: params.to,
    subject: "PropLink replied to your message",
    text: `PropLink replied to your message about your solicitor application. Read it and reply in the app:\n\n${baseUrl()}/solicitor/application#support`,
  });
}

// Phase 2 Task 8 — a private listing opened to verified Agents (new, or back
// in the pool after a mandate ended). Area only: no title, address or owner.

export async function sendPrivateListingEmail(params: {
  to: string;
  area: string;
  kind: string;
  listingId: string;
  returned: boolean;
}) {
  await mailer.send({
    to: params.to,
    subject: params.returned
      ? `A private ${params.kind} in ${params.area} is open to agents again`
      : `New private ${params.kind} in ${params.area} on PropLink`,
    text: `${
      params.returned
        ? "A landlord's property is open to proposals again after a mandate ended."
        : "A landlord's property passed PropLink review and is open to verified agents."
    }\n\nSee it and send a proposal: ${baseUrl()}/agent/marketplace/${params.listingId}`,
  });
}

// Phase 3 Task 1 — subscription payment failed (mandatory notice).

export async function sendPaymentFailedEmail(params: { to: string; graceDays: number }) {
  await mailer.send({
    to: params.to,
    subject: "Your PropLink subscription payment failed",
    text: `We could not take your latest subscription payment. Our payment provider will retry automatically.\n\nPlease update your payment details within ${params.graceDays} days to keep chatting without interruption. After that, your chats become read-only until the subscription is renewed.\n\nManage billing: ${baseUrl()}/account/billing`,
  });
}

// Phase 3 — chat. Emails never contain message text (confidentiality).

export async function sendChatAuthorisedEmail(params: { to: string; threadId: string }) {
  await mailer.send({
    to: params.to,
    subject: "PropLink opened a conversation for you",
    text: `PropLink authorised a new conversation for you.\n\nOpen it: ${baseUrl()}/messages/${params.threadId}`,
  });
}

export async function sendNewChatMessageEmail(params: { to: string; threadId: string }) {
  await mailer.send({
    to: params.to,
    subject: "You have a new message on PropLink",
    text: `You have a new message. For privacy, messages are shown only in PropLink.\n\nRead it: ${baseUrl()}/messages/${params.threadId}`,
  });
}

// V3-6 (ADR-105) — booked calls. No names, no phone numbers; the time is
// shown in UK time and the member answers in PropLink.

export type CallNotice =
  "requested" | "proposed" | "accepted" | "declined" | "cancelled" | "summary_due";

const CALL_NOTICE: Record<CallNotice, { subject: string; line: string }> = {
  requested: {
    subject: "Someone asked you for a call on PropLink",
    line: "You have been asked for a call on",
  },
  proposed: {
    subject: "A new time was proposed for your PropLink call",
    line: "Another time was proposed for your call:",
  },
  accepted: {
    subject: "Your PropLink call is booked",
    line: "Your call is booked for",
  },
  declined: {
    subject: "Your PropLink call request was declined",
    line: "The request was declined for the call on",
  },
  cancelled: {
    subject: "A PropLink call was cancelled",
    line: "This call was cancelled:",
  },
  summary_due: {
    subject: "Please post the written summary of your PropLink call",
    line: "A decision was made on your call of",
  },
};

export async function sendCallEmail(params: {
  to: string;
  threadId: string;
  notice: CallNotice;
  startsAt: Date;
}) {
  const when = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Europe/London",
  }).format(params.startsAt);
  const { subject, line } = CALL_NOTICE[params.notice];
  const extra =
    params.notice === "accepted"
      ? "\n\nYou can join in PropLink from 5 minutes before until 15 minutes after that time."
      : params.notice === "summary_due"
        ? "\n\nPlease post a written summary in the chat so both of you have a record."
        : "";
  await mailer.send({
    to: params.to,
    subject,
    text: `${line} ${when} (UK time).${extra}\n\nOpen the chat: ${baseUrl()}/messages/${params.threadId}`,
  });
}

// Task 2.5 — public property detail page enquiry notification.

export async function sendNewEnquiryEmail(params: {
  to: string;
  listingTitle: string;
  fromName: string;
  fromEmail: string;
  contactPhone: string | null;
  message: string;
}) {
  await mailer.send({
    to: params.to,
    subject: `New enquiry on "${params.listingTitle}"`,
    text: `${params.fromName} (${params.fromEmail}) sent an enquiry about "${params.listingTitle}" on PropLink UK.${
      params.contactPhone ? `\nPreferred phone: ${params.contactPhone}` : ""
    }\n\nMessage:\n${params.message}\n\nReply directly to this email, or view the enquiry in your PropLink UK agent portal.`,
  });
}

// Phase 1 Task 3 — Agent invitation (ADR-023). The token is in the URL
// fragment, which browsers never send to the server or in a Referer header.

export async function sendAgentInviteEmail(params: {
  to: string;
  inviteUrl: string;
  expiresAt: Date;
}) {
  const expires = params.expiresAt.toUTCString();
  await mailer.send({
    to: params.to,
    subject: "You're invited to join PropLink UK as an agent",
    text: `PropLink UK has invited you to create an agent account.\n\nAccept the invitation and set your password here:\n${params.inviteUrl}\n\nThis link works once, only for this email address, and expires on ${expires}.\n\nIf you were not expecting this invitation, ignore this email.`,
  });
}

// Phase 4 Task 5 — a project's Solicitor account (ADR-047).
export async function sendSolicitorInviteEmail(params: {
  to: string;
  inviteUrl: string;
  expiresAt: Date;
  projectTitle: string;
}) {
  const expires = params.expiresAt.toUTCString();
  await mailer.send({
    to: params.to,
    subject: `PropLink UK: your Solicitor account for "${params.projectTitle}"`,
    text: `PropLink UK has appointed you as the Solicitor for the project "${params.projectTitle}" and invites you to create its Solicitor account.\n\nAccept the invitation and set your password here:\n${params.inviteUrl}\n\nThe account gives access to this one project only. Two-factor authentication is required before you can use it.\n\nThis link works once, only for this email address, and expires on ${expires}.\n\nIf you were not expecting this invitation, ignore this email.`,
  });
}

// ADR-086 S2: an existing Solicitor account is offered a new project in the
// app. No link token: they sign in (with MFA) and accept or decline there.
export async function sendSolicitorInstructionEmail(params: {
  to: string;
  projectTitle: string;
  firmName: string;
  expiresAt: Date;
}) {
  await mailer.send({
    to: params.to,
    subject: `PropLink UK: new project instruction "${params.projectTitle}"`,
    text: `PropLink UK would like to appoint you, at ${params.firmName}, as the Solicitor for the project "${params.projectTitle}".\n\nSign in to your Solicitor account to accept or decline it:\n${baseUrl()}/solicitor\n\nThe instruction expires on ${params.expiresAt.toUTCString()}. Until you accept, you have no access to the project.\n\nIf you were not expecting this, contact PropLink.`,
  });
}

// ADR-086 S3: choosing the project Solicitor. Plain notices; details are
// only in PropLink.
export type SolicitorChoiceNotice = "chosen" | "conflict" | "rejected" | "appointed";

const SOLICITOR_CHOICE_COPY: Record<
  SolicitorChoiceNotice,
  { subject: string; body: string }
> = {
  chosen: {
    subject: "The Lead Investor chose a solicitor firm",
    body: "The Lead Investor chose the firm that will act for the investors on this project. If you have any link to the firm, or a specific conflict, say so in PropLink before it is appointed.",
  },
  conflict: {
    subject: "The agent raised a conflict about your solicitor choice",
    body: "The agent raised a conflict about the firm you chose. PropLink will review it; you may withdraw the choice and pick another firm.",
  },
  rejected: {
    subject: "PropLink did not appoint your solicitor choice",
    body: "PropLink did not appoint the firm you chose. The reason is in PropLink; please choose another firm from the panel.",
  },
  appointed: {
    subject: "The project solicitor has been instructed",
    body: "PropLink has instructed a solicitor from the chosen firm. They confirm they have no conflict of interest when accepting.",
  },
};

export async function sendSolicitorChoiceEmail(params: {
  to: string;
  notice: SolicitorChoiceNotice;
  projectTitle: string;
  firmName: string;
  path: string;
}) {
  const copy = SOLICITOR_CHOICE_COPY[params.notice];
  await mailer.send({
    to: params.to,
    subject: `${copy.subject}: "${params.projectTitle}"`,
    text: `${copy.body}

Firm: ${params.firmName}
"${params.projectTitle}": ${baseUrl()}${params.path}`,
  });
}

// ADR-090: the appointed firm names the solicitor who will act. Sent to the
// firm's contact email on the panel; the link carries a single-use token.
export async function sendSolicitorNominationEmail(params: {
  to: string;
  firmName: string;
  projectTitle: string;
  nominationUrl: string;
  expiresAt: Date;
}) {
  await mailer.send({
    to: params.to,
    subject: `PropLink UK: ${params.firmName} is instructed on "${params.projectTitle}"`,
    text: `PropLink UK has appointed ${params.firmName} to act for the investors on the project "${params.projectTitle}".

Please tell us which solicitor at your firm will handle it:
${params.nominationUrl}

Enter their name and their own work email. We will send them their PropLink invitation (or, if they already use PropLink, an instruction in their account). They confirm they have no conflict of interest when they accept.

This link works once and expires on ${params.expiresAt.toUTCString()}.

If you were not expecting this, contact PropLink.`,
  });
}

/** True when emails are only logged (development): nothing is actually sent. */
export function isMockMailer(): boolean {
  return getServerEnv().EMAIL_PROVIDER !== "resend";
}

// Phase 1 Task 5 — existing (pre-invite) Agents are asked to sign in and
// confirm their account. No token: the confirmation happens after sign-in.
export async function sendAgentMigrationNotice(params: { to: string; name: string }) {
  await mailer.send({
    to: params.to,
    subject: "Action needed: confirm your PropLink UK agent account",
    text: `Hello ${params.name},\n\nPropLink UK now admits agents by invitation. Your existing account stays active, but you need to confirm it so PropLink can authorise it for new features.\n\nSign in and confirm your account here:\n${baseUrl()}/agent/confirm\n\nIt takes less than a minute. If you no longer use PropLink, you can ignore this email.`,
  });
}

// Phase 4 — investor projects. Plain notices; details are only in PropLink.

export type ProjectNotice =
  | "published"
  | "lead_nominated"
  | "lead_accepted"
  | "lead_declined"
  | "lead_withdrawn"
  | "lead_approved"
  | "lead_rejected"
  | "project_open"
  | "lead_committed"
  | "lead_pledge_withdrawn"
  | "update"
  | "ledger_correction"
  | "settled"
  // ADR-097: Lead competition.
  | "lead_round_open"
  | "lead_offer"
  | "lead_confirmed_agent"
  | "lead_not_chosen"
  | "lead_proof_rejected"
  | "solicitor_bid_invite"
  | "solicitor_ranked_first"
  | "solicitor_not_chosen"
  | "solicitor_conflict_raised"
  // ADR-103: Co-Investor competition.
  | "co_investor_round_open"
  | "co_investor_accepted"
  | "co_investor_not_chosen"
  | "co_investor_excluded"
  | "review_requested";

const PROJECT_COPY: Record<ProjectNotice, { subject: string; body: string }> = {
  published: {
    subject: "A new investment project is open for interest",
    body: "An agent published a project you can review. Pledges are expressions of interest until an agreement is signed; capital is at risk.",
  },
  lead_nominated: {
    subject: "You were nominated as Lead Investor",
    body: "The project's agent nominated you as its Lead Investor. Accept or decline in PropLink; PropLink then reviews the nomination.",
  },
  lead_accepted: {
    subject: "Your Lead Investor nominee accepted",
    body: "The investor you nominated accepted. PropLink will review and confirm the Lead.",
  },
  lead_declined: {
    subject: "Your Lead Investor nominee declined",
    body: "The investor you nominated declined. You can nominate another interested investor.",
  },
  lead_withdrawn: {
    subject: "A Lead Investor nomination was withdrawn",
    body: "The agent withdrew your nomination as Lead Investor.",
  },
  lead_round_open: {
    subject: "A new project is open for Lead proposals",
    body: "A project is open for sealed Lead Investor proposals. Send your plan, budget, timeline, the profit split you offer Co-Investors and proof of funds before the window closes.",
  },
  lead_offer: {
    subject: "Your Lead proposal was chosen: please confirm",
    body: "Your proposal ranked first. Confirm in PropLink before the deadline shown on the project, or the next proposal is offered.",
  },
  lead_confirmed_agent: {
    subject: "Your project has its Lead Investor",
    body: "The winning Lead Investor confirmed. The Lead pledges first; co-investors can then pledge.",
  },
  lead_not_chosen: {
    subject: "Your Lead proposal was not chosen",
    body: "Another proposal was chosen to lead this project. You can see your own score and, if you disagree, appeal in PropLink.",
  },
  co_investor_round_open: {
    subject: "A project is taking Co-Investor offers",
    body: "The Lead Investor has committed and the project is taking sealed offers from Co-Investors: the amount and the profit share you ask. Offers are ranked when the window closes.",
  },
  co_investor_accepted: {
    subject: "Your Co-Investor offer was accepted",
    body: "Your offer ranked high enough to be accepted and is now your pledge on the project. It stays an expression of interest until you sign the agreement.",
  },
  co_investor_not_chosen: {
    subject: "Your Co-Investor offer was not accepted",
    body: "The funding target was filled by higher-ranked offers. You can see how your offer was scored in PropLink.",
  },
  co_investor_excluded: {
    subject: "Your Co-Investor offer was removed",
    body: "PropLink removed your offer from the Co-Investor round. The reason is shown on the project in PropLink.",
  },
  review_requested: {
    subject: "The project is complete: leave your reviews",
    body: "The project's sale is confirmed. Please review the people you worked with; reviews help everyone choose well. An Admin checks each review before it is published.",
  },
  solicitor_bid_invite: {
    subject: "You are invited to bid for a project",
    body: "A project in your region needs a Solicitor. Confirm your fixed fee and disbursements for it in PropLink before bidding closes.",
  },
  solicitor_ranked_first: {
    subject: "Your bid ranked first",
    body: "Your fixed fee ranked first for a project. PropLink will check for conflicts and open the project workspace; you will be asked to accept the instruction.",
  },
  solicitor_not_chosen: {
    subject: "Another Solicitor was chosen",
    body: "Another Solicitor was appointed to a project you bid for. You can see your own score and breakdown in PropLink.",
  },
  solicitor_conflict_raised: {
    subject: "A conflict was raised about a Solicitor",
    body: "A party raised a possible conflict about the Solicitor chosen for a project. Review it before appointing.",
  },
  lead_proof_rejected: {
    subject: "Your proof of funds was not accepted",
    body: "PropLink could not accept the proof of funds on your Lead proposal. While the window is open you can upload a new one; see the reason in PropLink.",
  },
  lead_approved: {
    subject: "The Lead Investor is confirmed",
    body: "PropLink confirmed the project's Lead Investor. The Lead pledges their share first (at least 10% of the capital); co-investors can then pledge the rest.",
  },
  lead_rejected: {
    subject: "A Lead Investor nomination was not approved",
    body: "PropLink did not approve the Lead Investor nomination. The agent can nominate another investor.",
  },
  project_open: {
    subject: "A project you follow is open for pledges",
    body: "The Lead Investor of a project you expressed interest in has pledged their share. Co-investors can now pledge for the rest (expressions of interest until signed; capital is at risk).",
  },
  lead_committed: {
    subject: "The Lead Investor has pledged",
    body: "Your project's Lead Investor pledged their share. Co-investors can now pledge for the rest.",
  },
  lead_pledge_withdrawn: {
    subject: "The Lead Investor withdrew their pledge",
    body: "The project's Lead Investor cancelled their pledge before signing. Existing pledges stay; new co-investor pledges are paused until the Lead pledges again.",
  },
  update: {
    subject: "There is an update on your project",
    body: "There is a new update on a project you are part of.",
  },
  ledger_correction: {
    subject: "A correction was made to your project ledger",
    body: "PropLink approved a correction to a ledger entry that affects you. The original entry is kept; the correction is shown beside it. Your statement is updated.",
  },
  settled: {
    subject: "Your project has been settled",
    body: "The Solicitor recorded the settlement under the signed agreement. Your distributions and statement are ready in PropLink. Payments are made by the Solicitor outside PropLink.",
  },
};

export async function sendProjectEmail(params: {
  to: string;
  notice: ProjectNotice;
  projectTitle: string;
  path: string;
}) {
  const copy = PROJECT_COPY[params.notice];
  await mailer.send({
    to: params.to,
    subject: `${copy.subject}: "${params.projectTitle}"`,
    text: `${copy.body}\n\n"${params.projectTitle}": ${baseUrl()}${params.path}`,
  });
}

// Phase 5 Task 3 (ADR-056): saved-search alert. Plain text; titles and towns
// only (public listing data); the unsubscribe link needs no sign-in.

export async function sendSavedSearchAlertEmail(params: {
  to: string;
  searchName: string;
  listings: { id: string; title: string; city: string }[];
  unsubscribeToken: string;
}) {
  const lines = params.listings
    .map((l) => `- ${l.title}, ${l.city}: ${baseUrl()}/marketplace/${l.id}`)
    .join("\n");
  await mailer.send({
    to: params.to,
    subject: `New listings for "${params.searchName}"`,
    text: `New properties match your saved search "${params.searchName}" on PropLink UK:\n\n${lines}\n\nStop these alerts: ${baseUrl()}/alerts/unsubscribe/${params.unsubscribeToken}`,
  });
}

// ADR-087 — solicitor fees. Plain notices; amounts and details are in PropLink.

export type SolicitorFeeNotice =
  | "invoice_issued"
  | "invoice_voided"
  | "invoice_paid"
  | "invoice_refunded"
  | "payment_due"
  | "payment_confirmed";

const SOLICITOR_FEE_COPY: Record<SolicitorFeeNotice, { subject: string; body: string }> =
  {
    invoice_issued: {
      subject: "Your solicitor sent an invoice",
      body: "The project solicitor sent an invoice. You can pay it by card in PropLink; the payment goes straight to the law firm.",
    },
    invoice_voided: {
      subject: "A solicitor invoice was cancelled",
      body: "An invoice from the project solicitor was cancelled. There is nothing to pay for it.",
    },
    invoice_paid: {
      subject: "A solicitor invoice was paid",
      body: "The Lead Investor paid an invoice by card. The money goes to the firm's account and the payment is recorded as a legal fees project cost.",
    },
    invoice_refunded: {
      subject: "A solicitor invoice payment was refunded",
      body: "PropLink refunded a card payment of a solicitor invoice. The reason is in PropLink.",
    },
    payment_due: {
      subject: "Your solicitor recorded a payment that is due",
      body: "The project solicitor recorded an amount to pay by bank transfer to the firm's client account. Before you send money, call the firm on the phone number listed on the SRA register to confirm the bank details. Never trust bank details sent by email.",
    },
    payment_confirmed: {
      subject: "The Lead Investor confirmed a payment",
      body: "The Lead Investor confirmed they paid an amount you recorded to the firm's client account. Please check it has arrived.",
    },
  };

export async function sendSolicitorFeeEmail(params: {
  to: string;
  notice: SolicitorFeeNotice;
  projectTitle: string;
  path: string;
}) {
  const copy = SOLICITOR_FEE_COPY[params.notice];
  await mailer.send({
    to: params.to,
    subject: `${copy.subject}: "${params.projectTitle}"`,
    text: `${copy.body}

"${params.projectTitle}": ${baseUrl()}${params.path}`,
  });
}
