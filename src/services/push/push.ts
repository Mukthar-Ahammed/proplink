import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { db } from "@/lib/db";
import { getPushProvider, type PushPayload } from "@/services/push/provider";

/**
 * Web push (ADR-107; Brief v3.0 §9): "you have a new message" on the devices
 * a member turned it on in. A push never carries message text, names or
 * contact details. Best effort: a failure never blocks what triggered it.
 */

const MAX_DEVICES = 10;

const subscriptionSchema = z.object({
  endpoint: z
    .url()
    .max(1000)
    .refine((value) => value.startsWith("https://"), "Invalid subscription"),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/),
  }),
});

export function pushPublicKey(): string | null {
  return getPushProvider()?.publicKey ?? null;
}

/** Saves this browser's subscription for the signed-in member. */
export async function savePushSubscription(
  profileId: string,
  raw: unknown,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  if (!getPushProvider())
    return { ok: false, error: "Notifications are not available yet.", status: 503 };
  const parsed = subscriptionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Invalid subscription", status: 400 };
  const { endpoint, keys } = parsed.data;
  // A browser belongs to whoever signed in on it last.
  await db.pushSubscription.upsert({
    where: { endpoint },
    create: { id: randomUUID(), profileId, endpoint, ...keys },
    update: { profileId, ...keys },
  });
  const extra = await db.pushSubscription.findMany({
    where: { profileId },
    orderBy: { createdAt: "desc" },
    skip: MAX_DEVICES,
    select: { id: true },
  });
  if (extra.length > 0) {
    await db.pushSubscription.deleteMany({
      where: { id: { in: extra.map((row) => row.id) } },
    });
  }
  return { ok: true };
}

export async function removePushSubscription(profileId: string, endpoint: unknown) {
  if (typeof endpoint !== "string") return;
  await db.pushSubscription.deleteMany({ where: { profileId, endpoint } });
}

export async function pushDeviceCount(profileId: string): Promise<number> {
  return db.pushSubscription.count({ where: { profileId } });
}

/** Sends to every device of the member; returns how many were reached. */
export async function pushToProfile(
  profileId: string,
  payload: PushPayload,
): Promise<number> {
  try {
    const provider = getPushProvider();
    if (!provider) return 0;
    const targets = await db.pushSubscription.findMany({
      where: { profileId },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    let reached = 0;
    for (const { id, ...target } of targets) {
      try {
        const outcome = await provider.send(target, payload);
        if (outcome === "gone") {
          await db.pushSubscription.deleteMany({ where: { id } });
        } else {
          reached += 1;
          await db.pushSubscription.updateMany({
            where: { id },
            data: { lastSentAt: new Date() },
          });
        }
      } catch {
        console.error(JSON.stringify({ event: "push.send_failed" }));
      }
    }
    return reached;
  } catch {
    console.error(JSON.stringify({ event: "push.failed" }));
    return 0;
  }
}
