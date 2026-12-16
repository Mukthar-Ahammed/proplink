import "server-only";

import { createECDH } from "node:crypto";

import { getServerEnv } from "@/env";

/**
 * Web push sender (ADR-107). Consumed only through this interface. The mock
 * records what it would send; the live sender (the Web Push protocol with
 * VAPID keys) is not built yet, so production keeps push off.
 */
export type PushTarget = { endpoint: string; p256dh: string; auth: string };

export type PushPayload = {
  title: string;
  body: string;
  /** Same-site path opened when the notification is clicked. */
  path: string;
  /** Notifications with the same tag replace each other. */
  tag?: string;
};

export interface PushProvider {
  readonly name: "mock";
  /** The application server key browsers subscribe with (base64url). */
  readonly publicKey: string;
  /** "gone" means the browser dropped the subscription: delete it. */
  send(target: PushTarget, payload: PushPayload): Promise<"sent" | "gone">;
}

export class MockPushProvider implements PushProvider {
  readonly name = "mock" as const;
  /** A throwaway key so a browser can subscribe in local development. */
  readonly publicKey = (() => {
    const key = createECDH("prime256v1");
    key.generateKeys();
    return key.getPublicKey().toString("base64url");
  })();
  readonly sent: { target: PushTarget; payload: PushPayload }[] = [];

  async send(target: PushTarget, payload: PushPayload): Promise<"sent" | "gone"> {
    // Test hook: an endpoint ending in /gone behaves like an expired one.
    if (target.endpoint.endsWith("/gone")) return "gone";
    this.sent.push({ target, payload });
    return "sent";
  }
}

let override: PushProvider | null | undefined;
let mock: MockPushProvider | undefined;

/** Tests only: `null` simulates PUSH_PROVIDER=disabled. */
export function setPushProviderForTests(provider: PushProvider | null | undefined) {
  override = provider;
}

export function getPushProvider(): PushProvider | null {
  if (override !== undefined) return override;
  const env = getServerEnv();
  if (env.PUSH_PROVIDER !== "mock" || !env.ALLOW_MOCKS) return null;
  mock ??= new MockPushProvider();
  return mock;
}
