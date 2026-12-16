import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  ChatCallStatus,
  ChatPairType,
  Role,
  SubscriptionAudience,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { consumeRateLimits, type LimitSpec } from "@/services/auth/supabaseAuthService";
import { subscriptionState } from "@/services/billing/subscriptions";
import { broadcast, sendMessage } from "@/services/chat/messages";
import { counterpartLabel, threadAccess, type Viewer } from "@/services/chat/threads";
import { sendCallEmail, type CallNotice } from "@/services/email/mailer";
import { deliverOnce } from "@/services/notifications/deliveries";
import { databaseRule } from "@/services/projects/common";
import { getPlatformSettings } from "@/services/scoring/platformSettings";
import { DEFAULT_PLATFORM_SETTINGS } from "@/services/scoring/settingsSchema";

import {
  allowanceLeft,
  CALL_DURATIONS,
  callMonth,
  callPhase,
  callTier,
  JOIN_CLOSES_MINUTES_AFTER,
  joinState,
  joinWindow,
  timeProblem,
  type CallPhase,
  type CallTier,
} from "./callRules";
import { getCallProvider } from "./provider";

/**
 * Booked calls (ADR-105; Brief v3.0 §9). A call lives inside a one-to-one
 * chat, so the chat's rules decide who may call whom: the pair matrix, Admin
 * authorisation and subscriptions. One person asks for a time; the other
 * accepts, proposes another time or declines. There is no instant dialling
 * and no phone number anywhere.
 *
 * The join link is issued only inside the window (5 minutes before to 15
 * minutes after the start) and only while the member has allowance left. A
 * call uses allowance only when both people joined, so a missed call costs
 * nothing. Recording is not offered (see `provider.ts`).
 */

type Fail = { ok: false; error: string; status: number };
type Ok<T = object> = { ok: true } & T;
const bad = (error: string, status = 400): Fail => ({ ok: false, error, status });

const SUMMARY_MIN = 20;
const SUMMARY_MAX = 3500;

export function callsEnabled(): boolean {
  return getCallProvider() !== null;
}

function callLimits(profileId: string): LimitSpec[] {
  return [{ kind: "user", identifier: profileId, windowSeconds: 3600, limit: 30 }];
}

function logEvent(action: string, callId: string, meta: Record<string, unknown> = {}) {
  console.info(JSON.stringify({ event: "chat_call", action, callId, ...meta }));
}

// ── Allowance ────────────────────────────────────────────────────────────

async function tierOf(profileId: string): Promise<CallTier | null> {
  const profile = await db.profile.findUnique({
    where: { id: profileId },
    select: { role: true },
  });
  if (!profile) return null;
  if (profile.role !== Role.INVESTOR) return callTier(profile.role, null);
  const state = await subscriptionState({ profileId, role: profile.role }).catch(
    () => null,
  );
  const audience =
    state && (state.state === "active" || state.state === "grace")
      ? state.audience
      : null;
  return callTier(
    profile.role,
    audience === SubscriptionAudience.LEAD_INVESTOR ? "LEAD_INVESTOR" : "CO_INVESTOR",
  );
}

export type CallAllowance = {
  tier: CallTier | null;
  /** Null: no limit of their own (Landlords and Buyers). */
  limit: number | null;
  /** Calls this month that both people joined. */
  used: number;
};

/** The member's allowance in the calendar month (UTC) containing `when`. */
export async function callAllowance(
  profileId: string,
  when: Date = new Date(),
): Promise<CallAllowance> {
  const tier = await tierOf(profileId);
  const current = await getPlatformSettings().catch(() => null);
  const settings = current?.settings ?? DEFAULT_PLATFORM_SETTINGS;
  const { start, end } = callMonth(when);
  const used = await db.chatCall.count({
    where: {
      startsAt: { gte: start, lt: end },
      joinedAAt: { not: null },
      joinedBAt: { not: null },
      thread: { OR: [{ participantA: profileId }, { participantB: profileId }] },
    },
  });
  return { tier, limit: tier ? settings.callsPerMonth[tier] : null, used };
}

const overLimit = (allowance: CallAllowance) =>
  `You have used your ${allowance.limit} booked ${allowance.limit === 1 ? "call" : "calls"} for that month`;

// ── Loading a call with the chat's access rule ───────────────────────────

async function loadCall(viewer: Viewer, callId: string) {
  if (!z.uuid().safeParse(callId).success) return null;
  const call = await db.chatCall.findUnique({ where: { id: callId } });
  if (!call) return null;
  const access = await threadAccess(viewer, call.threadId);
  // Same answer for "missing" and "not yours".
  if (!access.ok) return null;
  return { call, access, isA: access.thread.participantA === viewer.profileId };
}

async function notify(
  profileId: string,
  threadId: string,
  callId: string,
  notice: CallNotice,
  startsAt: Date,
) {
  await deliverOnce({
    profileId,
    eventKey: "chat.call",
    dedupeKey: `call:${callId}:${notice}:${startsAt.getTime()}`,
    send: (to) => sendCallEmail({ to, threadId, notice, startsAt }),
  }).catch(() => undefined);
  await broadcast(threadId, "call", {});
}

const timeSchema = z.object({
  startsAt: z.coerce.date(),
  durationMinutes: z.coerce
    .number()
    .refine((value) => (CALL_DURATIONS as readonly number[]).includes(value), {
      message: "Choose 15, 30, 45 or 60 minutes",
    })
    .default(30),
});

// ── Booking ──────────────────────────────────────────────────────────────

/** Asks the other person in the chat for a call at a set time. */
export async function requestCall(
  viewer: Viewer,
  threadId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<Ok<{ callId: string }> | Fail> {
  if (!callsEnabled()) return bad("Booked calls are not available yet", 503);
  const parsed = timeSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the time");
  const problem = timeProblem(parsed.data.startsAt, now);
  if (problem) return bad(problem);
  const access = await threadAccess(viewer, threadId);
  if (!access.ok) return bad("Chat not found", 404);
  if (!access.canSend)
    return bad("Calls can be booked only while this chat is open", 403);
  if (!(await consumeRateLimits("chat_call", callLimits(viewer.profileId)))) {
    return bad("Too many call requests; try again later", 429);
  }
  const allowance = await callAllowance(viewer.profileId, parsed.data.startsAt);
  if (!allowanceLeft(allowance.limit, allowance.used))
    return bad(overLimit(allowance), 403);
  const live = await db.chatCall.findFirst({
    where: {
      threadId,
      OR: [
        { status: ChatCallStatus.REQUESTED, startsAt: { gt: now } },
        // An accepted call whose join window has not closed yet.
        {
          status: ChatCallStatus.ACCEPTED,
          startsAt: { gt: new Date(now.getTime() - JOIN_CLOSES_MINUTES_AFTER * 60_000) },
        },
      ],
    },
    select: { id: true },
  });
  if (live)
    return bad("This chat already has a call booked or waiting for an answer", 409);

  const id = randomUUID();
  try {
    await db.$transaction(async (tx) => {
      // A request nobody answered in time no longer blocks a new one.
      await tx.chatCall.updateMany({
        where: { threadId, status: ChatCallStatus.REQUESTED, startsAt: { lte: now } },
        data: { status: ChatCallStatus.CANCELLED, respondedAt: now },
      });
      await tx.chatCall.create({
        data: {
          id,
          threadId,
          requestedBy: viewer.profileId,
          proposedBy: viewer.profileId,
          startsAt: parsed.data.startsAt,
          durationMinutes: parsed.data.durationMinutes,
        },
      });
    });
  } catch (error) {
    if (databaseRule(error) || /Unique constraint|23505/.test(String(error))) {
      return bad("This chat already has a call waiting for an answer", 409);
    }
    throw error;
  }
  logEvent("REQUESTED", id, { threadId });
  await notify(access.counterpartId, threadId, id, "requested", parsed.data.startsAt);
  return { ok: true, callId: id };
}

/** The person asked proposes another time; the first person then answers. */
export async function proposeCallTime(
  viewer: Viewer,
  callId: string,
  raw: unknown,
  now: Date = new Date(),
): Promise<Ok | Fail> {
  const parsed = timeSchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the time");
  const problem = timeProblem(parsed.data.startsAt, now);
  if (problem) return bad(problem);
  const loaded = await loadCall(viewer, callId);
  if (!loaded) return bad("Call not found", 404);
  const { call, access } = loaded;
  if (!access.canSend)
    return bad("Calls can be booked only while this chat is open", 403);
  if (call.status !== ChatCallStatus.REQUESTED)
    return bad("This call is already answered", 409);
  if (call.proposedBy === viewer.profileId) {
    return bad("The other person answers the time you proposed", 409);
  }
  const moved = await db.chatCall.updateMany({
    where: {
      id: call.id,
      status: ChatCallStatus.REQUESTED,
      proposedBy: call.proposedBy,
      startsAt: call.startsAt,
    },
    data: {
      startsAt: parsed.data.startsAt,
      durationMinutes: parsed.data.durationMinutes,
      proposedBy: viewer.profileId,
    },
  });
  if (moved.count !== 1) return bad("This call has just changed; look again", 409);
  logEvent("PROPOSED", call.id);
  await notify(
    access.counterpartId,
    call.threadId,
    call.id,
    "proposed",
    parsed.data.startsAt,
  );
  return { ok: true };
}

/** The person asked accepts the time on the table; the room is made now. */
export async function acceptCall(
  viewer: Viewer,
  callId: string,
  now: Date = new Date(),
): Promise<Ok | Fail> {
  const provider = getCallProvider();
  if (!provider) return bad("Booked calls are not available yet", 503);
  const loaded = await loadCall(viewer, callId);
  if (!loaded) return bad("Call not found", 404);
  const { call, access } = loaded;
  if (!access.canSend)
    return bad("Calls can be booked only while this chat is open", 403);
  if (call.status !== ChatCallStatus.REQUESTED)
    return bad("This call is already answered", 409);
  if (call.proposedBy === viewer.profileId) {
    return bad("The other person answers the time you proposed", 409);
  }
  if (call.startsAt <= now) return bad("That time has passed; propose another", 409);
  const allowance = await callAllowance(viewer.profileId, call.startsAt);
  if (!allowanceLeft(allowance.limit, allowance.used))
    return bad(overLimit(allowance), 403);

  const endsAt = new Date(call.startsAt.getTime() + call.durationMinutes * 60_000);
  const room = await provider.createRoom({
    callId: call.id,
    startsAt: call.startsAt,
    endsAt,
  });
  const accepted = await db.chatCall.updateMany({
    where: {
      id: call.id,
      status: ChatCallStatus.REQUESTED,
      proposedBy: call.proposedBy,
      startsAt: call.startsAt,
    },
    data: {
      status: ChatCallStatus.ACCEPTED,
      respondedAt: now,
      provider: room.provider,
      roomRef: room.roomRef,
    },
  });
  if (accepted.count !== 1) return bad("This call has just changed; look again", 409);
  logEvent("ACCEPTED", call.id);
  await notify(access.counterpartId, call.threadId, call.id, "accepted", call.startsAt);
  return { ok: true };
}

/**
 * Declines a request (the person asked) or cancels (the person who proposed
 * the time; or either person, for an accepted call that nobody has joined).
 */
export async function declineOrCancelCall(
  viewer: Viewer,
  callId: string,
  now: Date = new Date(),
): Promise<Ok | Fail> {
  const loaded = await loadCall(viewer, callId);
  if (!loaded) return bad("Call not found", 404);
  const { call, access } = loaded;
  if (
    call.status !== ChatCallStatus.REQUESTED &&
    call.status !== ChatCallStatus.ACCEPTED
  ) {
    return bad("This call is already closed", 409);
  }
  if (call.joinedAAt || call.joinedBAt) return bad("This call has already started", 409);
  const declining =
    call.status === ChatCallStatus.REQUESTED && call.proposedBy !== viewer.profileId;
  const next = declining ? ChatCallStatus.DECLINED : ChatCallStatus.CANCELLED;
  const changed = await db.chatCall.updateMany({
    where: { id: call.id, status: call.status, joinedAAt: null, joinedBAt: null },
    data: { status: next, respondedAt: now },
  });
  if (changed.count !== 1) return bad("This call has just changed; look again", 409);
  logEvent(next, call.id);
  await notify(
    access.counterpartId,
    call.threadId,
    call.id,
    declining ? "declined" : "cancelled",
    call.startsAt,
  );
  return { ok: true };
}

// ── Joining ──────────────────────────────────────────────────────────────

/**
 * Issues the join link. Refused outside the window, when the chat is not
 * open, and when the member has no allowance left this month.
 */
export async function joinCall(
  viewer: Viewer,
  callId: string,
  now: Date = new Date(),
): Promise<Ok<{ url: string }> | Fail> {
  const provider = getCallProvider();
  if (!provider) return bad("Booked calls are not available yet", 503);
  const loaded = await loadCall(viewer, callId);
  if (!loaded) return bad("Call not found", 404);
  const { call, access, isA } = loaded;
  if (call.status !== ChatCallStatus.ACCEPTED || !call.roomRef) {
    return bad("This call is not booked", 409);
  }
  if (!access.canSend) return bad("This chat is not open, so the call cannot start", 403);
  const state = joinState(call.startsAt, now);
  if (state === "early") {
    return bad("You can join from 5 minutes before the agreed time", 403);
  }
  if (state === "late") {
    return bad("The join window closed 15 minutes after the agreed time", 403);
  }
  const counted = Boolean(call.joinedAAt && call.joinedBAt);
  const allowance = await callAllowance(viewer.profileId, call.startsAt);
  if (!allowanceLeft(allowance.limit, allowance.used, counted)) {
    return bad(overLimit(allowance), 403);
  }

  // First join only; a rejoin inside the window gets a fresh link.
  await db.chatCall.updateMany({
    where: { id: call.id, ...(isA ? { joinedAAt: null } : { joinedBAt: null }) },
    data: isA ? { joinedAAt: now } : { joinedBAt: now },
  });
  const me = await db.profile.findUnique({
    where: { id: viewer.profileId },
    select: { name: true },
  });
  const { closes } = joinWindow(call.startsAt);
  const endsAt = new Date(call.startsAt.getTime() + call.durationMinutes * 60_000);
  const link = await provider.joinLink({
    roomRef: call.roomRef,
    callId: call.id,
    participantKey: isA ? "A" : "B",
    // How the other person already sees this member in the chat.
    displayName: counterpartLabel(access.thread, access.counterpartId, me?.name ?? null),
    expiresAt: endsAt > closes ? endsAt : closes,
  });
  logEvent("JOINED", call.id, { participant: isA ? "A" : "B" });
  await broadcast(call.threadId, "call", {});
  return { ok: true, url: link.url };
}

// ── After the call: decision and written summary ─────────────────────────

/**
 * Who writes the summary: the Solicitor in a Solicitor chat (Brief §9);
 * otherwise the person who asked for the call.
 */
function summaryOwner(
  thread: { pairType: ChatPairType; participantA: string },
  call: { requestedBy: string },
): string {
  return thread.pairType === ChatPairType.SOLICITOR_PARTY
    ? thread.participantA
    : call.requestedBy;
}

/** Either person says, once, whether the call produced a decision. */
export async function markCallDecision(
  viewer: Viewer,
  callId: string,
  made: boolean,
  now: Date = new Date(),
): Promise<Ok | Fail> {
  const loaded = await loadCall(viewer, callId);
  if (!loaded) return bad("Call not found", 404);
  const { call, access } = loaded;
  if (!call.joinedAAt || !call.joinedBAt) {
    return bad("Only a call that both people joined can record a decision", 409);
  }
  if (call.decisionMade !== null) return bad("This is already recorded", 409);
  const marked = await db.chatCall.updateMany({
    where: { id: call.id, decisionMade: null },
    data: {
      decisionMade: made,
      decisionMarkedBy: viewer.profileId,
      decisionMarkedAt: now,
    },
  });
  if (marked.count !== 1) return bad("This is already recorded", 409);
  logEvent("DECISION", call.id, { made });
  if (made) {
    const owner = summaryOwner(access.thread, call);
    if (owner !== viewer.profileId) {
      await notify(owner, call.threadId, call.id, "summary_due", call.startsAt);
    } else {
      await broadcast(call.threadId, "call", {});
    }
  }
  return { ok: true };
}

/** Posts the written summary of a decision into the chat, once. */
export async function postCallSummary(
  viewer: Viewer,
  callId: string,
  raw: unknown,
): Promise<Ok | Fail> {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length < SUMMARY_MIN) {
    return bad(`Write the summary in at least ${SUMMARY_MIN} characters`);
  }
  if (text.length > SUMMARY_MAX)
    return bad(`Keep the summary under ${SUMMARY_MAX} characters`);
  const loaded = await loadCall(viewer, callId);
  if (!loaded) return bad("Call not found", 404);
  const { call, access } = loaded;
  if (call.decisionMade !== true)
    return bad("This call has no decision to summarise", 409);
  if (call.summaryMessageId) return bad("The summary is already posted", 409);
  if (summaryOwner(access.thread, call) !== viewer.profileId) {
    return bad("The other person writes this summary", 403);
  }
  const when = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Europe/London",
  }).format(call.startsAt);
  const sent = await sendMessage(viewer, call.threadId, {
    body: `Summary of the call on ${when} (UK time):\n\n${text}`,
    // Stable key: a retry is the same message.
    clientMessageId: `call-summary-${call.id}`,
    attachmentIds: [],
  });
  if (!sent.ok) return bad(sent.error, sent.status);
  await db.chatCall.updateMany({
    where: { id: call.id, summaryMessageId: null },
    data: { summaryMessageId: sent.message.id },
  });
  logEvent("SUMMARY_POSTED", call.id);
  return { ok: true };
}

// ── What the chat page shows ─────────────────────────────────────────────

export type CallView = {
  id: string;
  startsAt: string;
  durationMinutes: number;
  phase: CallPhase;
  /** The viewer put forward the current time (the other person answers). */
  proposedByMe: boolean;
  joinOpensAt: string;
  joinClosesAt: string;
  youJoined: boolean;
  theyJoined: boolean;
  /** Both joined and nobody has yet said whether a decision was made. */
  askDecision: boolean;
  /** A decision was made and the viewer owes the written summary. */
  summaryDueFromMe: boolean;
  summaryDueFromThem: boolean;
  summaryPosted: boolean;
};

export type CallsPanelData = {
  enabled: boolean;
  canBook: boolean;
  allowance: { limit: number | null; used: number };
  calls: CallView[];
};

/** Upcoming calls and the last few past ones, for a participant. */
export async function callsForThread(
  viewer: Viewer,
  threadId: string,
  now: Date = new Date(),
): Promise<CallsPanelData | null> {
  const access = await threadAccess(viewer, threadId);
  if (!access.ok || !access.canRead) return null;
  const isA = access.thread.participantA === viewer.profileId;
  const [rows, allowance] = await Promise.all([
    db.chatCall.findMany({
      where: { threadId },
      orderBy: { startsAt: "desc" },
      take: 8,
    }),
    callAllowance(viewer.profileId, now),
  ]);
  const calls = rows
    .map((call): CallView => {
      const window = joinWindow(call.startsAt);
      const owner = summaryOwner(access.thread, call);
      const both = Boolean(call.joinedAAt && call.joinedBAt);
      const summaryDue = call.decisionMade === true && !call.summaryMessageId;
      return {
        id: call.id,
        startsAt: call.startsAt.toISOString(),
        durationMinutes: call.durationMinutes,
        phase: callPhase(call, now),
        proposedByMe: call.proposedBy === viewer.profileId,
        joinOpensAt: window.opens.toISOString(),
        joinClosesAt: window.closes.toISOString(),
        youJoined: Boolean(isA ? call.joinedAAt : call.joinedBAt),
        theyJoined: Boolean(isA ? call.joinedBAt : call.joinedAAt),
        askDecision: both && call.decisionMade === null && now >= call.startsAt,
        summaryDueFromMe: summaryDue && owner === viewer.profileId,
        summaryDueFromThem: summaryDue && owner !== viewer.profileId,
        summaryPosted: Boolean(call.summaryMessageId),
      };
    })
    .reverse();
  return {
    enabled: callsEnabled(),
    canBook: callsEnabled() && access.canSend,
    allowance: { limit: allowance.limit, used: allowance.used },
    calls,
  };
}

/** For the room page: the call's chat and time, for a participant only. */
export async function callRoomInfo(viewer: Viewer, callId: string) {
  const loaded = await loadCall(viewer, callId);
  if (!loaded || loaded.call.status !== ChatCallStatus.ACCEPTED) return null;
  const { call, isA } = loaded;
  return {
    threadId: call.threadId,
    startsAt: call.startsAt,
    durationMinutes: call.durationMinutes,
    provider: call.provider,
    participantKey: isA ? ("A" as const) : ("B" as const),
  };
}
