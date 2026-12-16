"use client";

import { useEffect, useState } from "react";

const HEADERS = { "Content-Type": "application/json", "X-Proplink-Request": "1" };

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1)
    bytes[index] = raw.charCodeAt(index);
  return bytes;
}

type State = "checking" | "unsupported" | "off" | "on" | "blocked";

/**
 * ADR-107 (Brief v3.0 §9): turns "you have a new message" notifications on
 * for this browser. Rendered only when a push sender is configured.
 */
export function PushToggle({ publicKey }: { publicKey: string }) {
  const [state, setState] = useState<State>("checking");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        if (live) setState("unsupported");
        return;
      }
      if (Notification.permission === "denied") {
        if (live) setState("blocked");
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration("/push-sw.js");
      const current = await registration?.pushManager.getSubscription();
      if (live) setState(current ? "on" : "off");
    })().catch(() => live && setState("off"));
    return () => {
      live = false;
    };
  }, []);

  async function turnOn() {
    setBusy(true);
    setError(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      const registration = await navigator.serviceWorker.register("/push-sw.js");
      await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(publicKey),
      });
      const response = await fetch("/api/push/subscription", {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify(subscription.toJSON()),
      });
      if (!response.ok) {
        await subscription.unsubscribe();
        throw new Error("save");
      }
      setState("on");
    } catch {
      setError("Notifications could not be turned on. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setError(null);
    try {
      const registration = await navigator.serviceWorker.getRegistration("/push-sw.js");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/push/subscription", {
          method: "DELETE",
          headers: HEADERS,
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setState("off");
    } catch {
      setError("Notifications could not be turned off. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking") return null;
  return (
    <section
      className="rounded-lg border border-line bg-white p-4"
      data-testid="push-toggle"
    >
      <h2 className="text-sm font-semibold text-primary">Notifications on this device</h2>
      <p className="mt-1 text-sm text-muted">
        Get a notification when someone sends you a message. It only says you have a new
        message, never what it says or who sent it.
      </p>
      {state === "unsupported" && (
        <p className="mt-2 text-sm text-muted">This browser does not support them.</p>
      )}
      {state === "blocked" && (
        <p className="mt-2 text-sm text-muted">
          Notifications are blocked for this site in your browser settings.
        </p>
      )}
      {(state === "off" || state === "on") && (
        <button
          type="button"
          disabled={busy}
          onClick={state === "on" ? turnOff : turnOn}
          className="mt-3 rounded-lg border border-line px-3 py-2 text-sm font-semibold text-primary disabled:opacity-60"
        >
          {state === "on" ? "Turn off on this device" : "Turn on for this device"}
        </button>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
