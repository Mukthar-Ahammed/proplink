import "server-only";

import { createHmac } from "node:crypto";

import { getServerEnv } from "@/env";

/**
 * Video-call provider (ADR-105; Brief v3.0 §9, §12). Calls are consumed only
 * through this interface, like every other provider. The interface has no
 * recording method on purpose: recording is not offered until the legal
 * review (Brief §14), and a real adapter must create rooms with recording
 * off.
 */
export type CallRoom = { provider: string; roomRef: string };

export interface CallProvider {
  readonly name: string;
  /** A private two-person room, usable only around the booked time. */
  createRoom(input: { callId: string; startsAt: Date; endsAt: Date }): Promise<CallRoom>;
  /**
   * A link that lets one participant into the room until `expiresAt`. The
   * display name is the label the other person already sees in the chat,
   * never an account id, email or phone number.
   */
  joinLink(input: {
    roomRef: string;
    callId: string;
    participantKey: "A" | "B";
    displayName: string;
    expiresAt: Date;
  }): Promise<{ url: string }>;
}

/**
 * Development and tests: no video. The link opens a PropLink page that says
 * so. Tokens are signed so the page cannot be opened by guessing.
 */
export class MockCallProvider implements CallProvider {
  readonly name = "mock";

  async createRoom(input: { callId: string }): Promise<CallRoom> {
    return { provider: this.name, roomRef: `mock-${input.callId}` };
  }

  async joinLink(input: {
    callId: string;
    participantKey: "A" | "B";
    expiresAt: Date;
  }): Promise<{ url: string }> {
    const expires = Math.floor(input.expiresAt.getTime() / 1000);
    const token = mockRoomToken(input.callId, input.participantKey, expires);
    return {
      url: `/calls/${input.callId}/room?p=${input.participantKey}&e=${expires}&t=${token}`,
    };
  }
}

function mockSecret(): string {
  return process.env.AUTH_SECRET ?? process.env.CRON_SECRET ?? "proplink-mock-calls";
}

export function mockRoomToken(callId: string, participant: string, expires: number) {
  return createHmac("sha256", mockSecret())
    .update(`${callId}:${participant}:${expires}`)
    .digest("base64url");
}

let override: CallProvider | null | undefined;

/** Tests only: `null` simulates CALLS_PROVIDER=disabled. */
export function setCallProviderForTests(provider: CallProvider | null | undefined) {
  override = provider;
}

/** The configured provider, or null when booked calls are switched off. */
export function getCallProvider(): CallProvider | null {
  if (override !== undefined) return override;
  const env = getServerEnv();
  if (env.CALLS_PROVIDER === "disabled") return null;
  if (!env.ALLOW_MOCKS) return null;
  return new MockCallProvider();
}

/** Whether a mock room link is genuine and still valid. */
export function mockRoomLinkValid(
  callId: string,
  participant: string,
  expires: number,
  token: string | undefined,
  now: Date = new Date(),
): boolean {
  return (
    Number.isFinite(expires) &&
    expires * 1000 >= now.getTime() &&
    token === mockRoomToken(callId, participant, expires)
  );
}
