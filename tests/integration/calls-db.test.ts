import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { legacyRound } from "../helpers/agent-competition-fixtures";
import { person, type Person } from "../helpers/project-fixtures";
import { completeSiteVisit } from "../helpers/site-visit-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", () => ({
  consumeRateLimits: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/services/email/mailer", () => ({
  sendNewProposalEmail: vi.fn(),
  sendChatAuthorisedEmail: vi.fn(),
  sendNewChatMessageEmail: vi.fn(),
  sendMandateEmail: vi.fn(),
  sendCallEmail: vi.fn(),
}));

import { Role } from "@/generated/prisma/enums";
import {
  acceptCall,
  callAllowance,
  callsForThread,
  declineOrCancelCall,
  joinCall,
  markCallDecision,
  postCallSummary,
  proposeCallTime,
  requestCall,
} from "@/services/calls/calls";
import { listContactFlags, listMessages, sendMessage } from "@/services/chat/messages";
import { decideThreads } from "@/services/chat/threads";
import { sendCallEmail } from "@/services/email/mailer";
import { MockPushProvider, setPushProviderForTests } from "@/services/push/provider";
import {
  pushDeviceCount,
  removePushSubscription,
  savePushSubscription,
} from "@/services/push/push";
import { submitProposal } from "@/services/landlord/marketplace";
import {
  getPlatformSettings,
  updatePlatformSettings,
} from "@/services/scoring/platformSettings";

/**
 * V3-6 (ADR-105, migration 20261218000000) against the disposable local
 * Postgres: booking, the join window, the monthly allowance, missed calls,
 * the decision summary and the contact-detail log. Time moves through the
 * services' `now` argument.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (hasDb) await client.end();
});

const as = (p: Person, role: Role) => ({ ...p, role });
const MIN = 60_000;
const DAY = 86_400_000;

/** A Landlord and a subscribed Agent in an open, Admin-authorised chat. */
async function openChat() {
  const admin = await person(client, "ADMIN");
  const landlord = await person(client, "LANDLORD");
  const agent = await person(client, "AGENT");
  const listingId = randomUUID();
  await client.query(
    `INSERT INTO public.landlord_listings
       (id, "ownerId", "createdBy", status, title, city, "submittedAt", "reviewedAt", "reviewedBy", "updatedAt")
     VALUES ($1, $2, $2, 'APPROVED', 'Calls terrace', 'Leeds', now(), now(), $3, now())`,
    [listingId, landlord.profileId, admin.profileId],
  );
  await legacyRound(client, listingId);
  await completeSiteVisit(client, listingId, agent.profileId);
  const proposal = await submitProposal(as(agent, Role.AGENT), listingId, {
    valuation: "180000",
    feeType: "PERCENT",
    feePercent: "1.25",
    contractMonths: "6",
    terms: "We manage the refurbishment and the sale within six months.",
    pitch: "Specialists in distressed terraced housing in north Leeds.",
  });
  if (!proposal.ok) throw new Error(proposal.error);
  const { rows } = await client.query(
    `SELECT id FROM public.chat_threads WHERE "contextId" = $1 AND "participantB" = $2`,
    [listingId, agent.profileId],
  );
  const threadId = rows[0].id as string;
  const decided = await decideThreads(as(admin, Role.ADMIN), [threadId], "APPROVE");
  expect(decided).toEqual({ ok: true, decided: 1 });
  return {
    admin,
    threadId,
    landlord: as(landlord, Role.LANDLORD),
    agent: as(agent, Role.AGENT),
  };
}

/** Books a call at `startsAt` (Landlord asks, Agent accepts) and returns its id. */
async function booked(
  chat: Awaited<ReturnType<typeof openChat>>,
  startsAt: Date,
  now: Date,
): Promise<string> {
  const asked = await requestCall(
    chat.landlord,
    chat.threadId,
    { startsAt: startsAt.toISOString(), durationMinutes: 30 },
    now,
  );
  if (!asked.ok) throw new Error(asked.error);
  const accepted = await acceptCall(chat.agent, asked.callId, now);
  if (!accepted.ok) throw new Error(accepted.error);
  return asked.callId;
}

describe.skipIf(!hasDb)("booked calls and contact-detail log (Brief §9)", () => {
  it("books by request and answer; joins only inside the window; summary goes to the chat", async () => {
    const chat = await openChat();
    const now = new Date("2027-03-10T10:00:00Z");
    const start = new Date("2027-03-10T14:00:00Z");

    // No instant dialling; outsiders see nothing.
    expect(
      await requestCall(
        chat.landlord,
        chat.threadId,
        { startsAt: now.toISOString() },
        now,
      ),
    ).toMatchObject({ ok: false, status: 400 });
    const outsider = as(await person(client, "AGENT"), Role.AGENT);
    expect(
      await requestCall(outsider, chat.threadId, { startsAt: start.toISOString() }, now),
    ).toMatchObject({ ok: false, status: 404 });

    const asked = await requestCall(
      chat.landlord,
      chat.threadId,
      { startsAt: start.toISOString(), durationMinutes: 30 },
      now,
    );
    if (!asked.ok) throw new Error(asked.error);
    expect(vi.mocked(sendCallEmail)).toHaveBeenCalledWith(
      expect.objectContaining({ notice: "requested", threadId: chat.threadId }),
    );
    // One request at a time; the asker cannot accept their own time.
    expect(
      await requestCall(
        chat.agent,
        chat.threadId,
        { startsAt: start.toISOString() },
        now,
      ),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await acceptCall(chat.landlord, asked.callId, now)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(await acceptCall(outsider, asked.callId, now)).toMatchObject({
      ok: false,
      status: 404,
    });

    // The Agent proposes another time; now the Landlord answers.
    const later = new Date("2027-03-10T16:00:00Z");
    expect(
      await proposeCallTime(
        chat.agent,
        asked.callId,
        { startsAt: later.toISOString() },
        now,
      ),
    ).toEqual({ ok: true });
    expect(await acceptCall(chat.agent, asked.callId, now)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(await acceptCall(chat.landlord, asked.callId, now)).toEqual({ ok: true });

    // The time is fixed once answered (database rule).
    await expect(
      client.query(`UPDATE public.chat_calls SET "startsAt" = now() WHERE id = $1`, [
        asked.callId,
      ]),
    ).rejects.toThrow(/fixed once a call is answered/);

    // Join: refused early and late, allowed from 5 minutes before to 15 after.
    const at = (minutes: number) => new Date(later.getTime() + minutes * MIN);
    expect(await joinCall(chat.agent, asked.callId, at(-6))).toMatchObject({
      ok: false,
      status: 403,
      error: expect.stringMatching(/5 minutes before/),
    });
    expect(await joinCall(outsider, asked.callId, at(0))).toMatchObject({
      ok: false,
      status: 404,
    });
    const first = await joinCall(chat.agent, asked.callId, at(-5));
    expect(first).toMatchObject({ ok: true, url: expect.stringMatching(/^\/calls\//) });
    // Before both joined there is no decision to record.
    expect(await markCallDecision(chat.agent, asked.callId, true, at(1))).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(await joinCall(chat.landlord, asked.callId, at(15))).toMatchObject({
      ok: true,
    });
    expect(await joinCall(chat.landlord, asked.callId, at(16))).toMatchObject({
      ok: false,
      status: 403,
      error: expect.stringMatching(/closed 15 minutes after/),
    });
    // A call someone joined is not cancelled.
    expect(await declineOrCancelCall(chat.agent, asked.callId, at(2))).toMatchObject({
      ok: false,
      status: 409,
    });

    // Both joined: it counts once for each of them.
    expect((await callAllowance(chat.agent.profileId, later)).used).toBe(1);
    expect(await callAllowance(chat.landlord.profileId, later)).toMatchObject({
      limit: null,
      used: 1,
    });

    // Decision, recorded once; the person who asked writes the summary.
    const panel = await callsForThread(chat.agent, chat.threadId, at(40));
    expect(panel?.calls.at(-1)).toMatchObject({ phase: "completed", askDecision: true });
    expect(await markCallDecision(chat.agent, asked.callId, true, at(40))).toEqual({
      ok: true,
    });
    expect(
      await markCallDecision(chat.landlord, asked.callId, false, at(41)),
    ).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(
      await postCallSummary(
        chat.agent,
        asked.callId,
        "We agreed the fee and the start date.",
      ),
    ).toMatchObject({ ok: false, status: 403 });
    expect(await postCallSummary(chat.landlord, asked.callId, "Too short")).toMatchObject(
      {
        ok: false,
        status: 400,
      },
    );
    expect(
      await postCallSummary(
        chat.landlord,
        asked.callId,
        "We agreed a 1.25% fee and that works start on 1 April.",
      ),
    ).toEqual({ ok: true });
    expect(
      await postCallSummary(
        chat.landlord,
        asked.callId,
        "A second summary for the same call.",
      ),
    ).toMatchObject({ ok: false, status: 409 });
    const read = await listMessages(chat.agent, chat.threadId);
    expect(read.ok && read.messages.at(-1)?.body).toMatch(
      /^Summary of the call on .*\n\nWe agreed a 1\.25% fee/,
    );

    // Records are kept.
    await expect(
      client.query(`DELETE FROM public.chat_calls WHERE id = $1`, [asked.callId]),
    ).rejects.toThrow(/kept/);
  }, 300_000);

  it("refuses to join over the monthly limit; a missed call costs nothing", async () => {
    const before = await getPlatformSettings();
    const settingsAdmin = await person(client, "ADMIN");
    const set = await updatePlatformSettings(
      settingsAdmin,
      {
        ...before.settings,
        callsPerMonth: { ...before.settings.callsPerMonth, AGENT: 1 },
      },
      "calls test: one call a month for Agents",
    );
    expect(set.ok).toBe(true);
    try {
      const chat = await openChat();
      const now = new Date("2027-05-02T09:00:00Z");
      const day = (n: number) => new Date(now.getTime() + n * DAY);

      // Missed: only the Agent joins. Nothing is used.
      const missed = await booked(chat, day(1), now);
      expect(await joinCall(chat.agent, missed, day(1))).toMatchObject({ ok: true });
      expect((await callAllowance(chat.agent.profileId, day(1))).used).toBe(0);
      const view = await callsForThread(chat.agent, chat.threadId, day(2));
      expect(view?.calls.at(-1)?.phase).toBe("missed");

      // The next call takes place: the one call of the month is used.
      const held = await booked(chat, day(3), day(2));
      expect(await joinCall(chat.agent, held, day(3))).toMatchObject({ ok: true });
      expect(await joinCall(chat.landlord, held, day(3))).toMatchObject({ ok: true });
      expect(await callAllowance(chat.agent.profileId, day(3))).toMatchObject({
        tier: "AGENT",
        limit: 1,
        used: 1,
      });
      // Rejoining the counted call inside its window is still allowed.
      expect(await joinCall(chat.agent, held, day(3))).toMatchObject({ ok: true });

      // Over the limit: the Agent can neither accept nor ask for another this month.
      const third = await requestCall(
        chat.landlord,
        chat.threadId,
        { startsAt: day(5).toISOString() },
        day(4),
      );
      if (!third.ok) throw new Error(third.error);
      expect(await acceptCall(chat.agent, third.callId, day(4))).toMatchObject({
        ok: false,
        status: 403,
        error: expect.stringMatching(/used your 1 booked call/),
      });
      // Booked before the limit was reached: joining is refused all the same.
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        `UPDATE public.chat_calls SET status = 'ACCEPTED', provider = 'mock', "roomRef" = 'mock-x' WHERE id = $1`,
        [third.callId],
      );
      await client.query("COMMIT");
      expect(await joinCall(chat.agent, third.callId, day(5))).toMatchObject({
        ok: false,
        status: 403,
        error: expect.stringMatching(/used your 1 booked call/),
      });
      // The Landlord has no limit of their own.
      expect(await joinCall(chat.landlord, third.callId, day(5))).toMatchObject({
        ok: true,
      });
      // Next month the allowance is fresh.
      expect((await callAllowance(chat.agent.profileId, day(40))).used).toBe(0);
    } finally {
      await updatePlatformSettings(settingsAdmin, before.settings, "calls test: restore");
    }
  }, 300_000);

  it("logs contact details typed in chat without blocking the message", async () => {
    const chat = await openChat();
    const send = (body: string) =>
      sendMessage(chat.agent, chat.threadId, {
        body,
        clientMessageId: randomUUID(),
        attachmentIds: [],
      });
    const clean = await send("The asking price is £250,000; completion on 12/03/2027.");
    const flagged = await send("Ring me on 07700 900123 or jo at gmail.com");
    if (!clean.ok || !flagged.ok) throw new Error("send failed");
    const { rows } = await client.query(
      `SELECT "messageId", phones, emails FROM public.chat_contact_flags WHERE "threadId" = $1`,
      [chat.threadId],
    );
    expect(rows).toEqual([{ messageId: flagged.message.id, phones: 1, emails: 1 }]);
    // Delivered all the same.
    const read = await listMessages(chat.landlord, chat.threadId);
    expect(read.ok && read.messages.map((m) => m.body)).toContain(
      "Ring me on 07700 900123 or jo at gmail.com",
    );
    expect((await listContactFlags()).some((f) => f.threadId === chat.threadId)).toBe(
      true,
    );
    // Append-only.
    await expect(
      client.query(`DELETE FROM public.chat_contact_flags WHERE "threadId" = $1`, [
        chat.threadId,
      ]),
    ).rejects.toThrow(/append-only/);
  }, 300_000);

  it("pushes 'you have a new message' to the recipient's devices, never the text (ADR-107)", async () => {
    const chat = await openChat();
    const provider = new MockPushProvider();
    const key = "B".repeat(87);
    const device = (path: string) => ({
      endpoint: `https://push.example.test/${randomUUID()}/${path}`,
      keys: { p256dh: key, auth: "a".repeat(22) },
    });
    try {
      // Off: nothing can be saved.
      setPushProviderForTests(null);
      expect(
        await savePushSubscription(chat.landlord.profileId, device("ok")),
      ).toMatchObject({ ok: false, status: 503 });

      setPushProviderForTests(provider);
      expect(
        await savePushSubscription(chat.landlord.profileId, {
          endpoint: "http://insecure.example.test/x",
          keys: { p256dh: key, auth: "a".repeat(22) },
        }),
      ).toMatchObject({ ok: false, status: 400 });
      const live = device("ok");
      expect(await savePushSubscription(chat.landlord.profileId, live)).toEqual({
        ok: true,
      });
      expect(await savePushSubscription(chat.landlord.profileId, device("gone"))).toEqual(
        {
          ok: true,
        },
      );
      expect(await pushDeviceCount(chat.landlord.profileId)).toBe(2);

      const sent = await sendMessage(chat.agent, chat.threadId, {
        body: "The survey is booked for Tuesday.",
        clientMessageId: randomUUID(),
        attachmentIds: [],
      });
      expect(sent.ok).toBe(true);
      // One push, to the Landlord's live device; the dead one is forgotten.
      expect(provider.sent).toHaveLength(1);
      expect(provider.sent[0].target.endpoint).toBe(live.endpoint);
      expect(provider.sent[0].payload).toEqual({
        title: "PropLink",
        body: "You have a new message.",
        path: `/messages/${chat.threadId}`,
        tag: `chat-${chat.threadId}`,
      });
      expect(JSON.stringify(provider.sent)).not.toContain("survey");
      expect(await pushDeviceCount(chat.landlord.profileId)).toBe(1);
      // The sender is not pushed; turning it off removes the device.
      expect(await pushDeviceCount(chat.agent.profileId)).toBe(0);
      await removePushSubscription(chat.landlord.profileId, live.endpoint);
      expect(await pushDeviceCount(chat.landlord.profileId)).toBe(0);
    } finally {
      setPushProviderForTests(undefined);
    }
  }, 300_000);
});
