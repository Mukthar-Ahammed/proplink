"use client";

import { useActionState, useEffect, useRef } from "react";

export type SupportFormState =
  { kind: "idle" } | { kind: "error"; message: string } | { kind: "sent" };

type Message = { id: string; fromAdmin: boolean; body: string; createdAt: string };

const time = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
  }).format(new Date(iso));

/**
 * The applicant ↔ PropLink support conversation (ADR-095). The viewer's own
 * messages sit on the right.
 */
export function SupportThread({
  messages,
  viewer,
  send,
  hidden,
  emptyText,
}: {
  messages: Message[];
  viewer: "applicant" | "admin";
  send: (previous: SupportFormState, formData: FormData) => Promise<SupportFormState>;
  hidden?: Record<string, string>;
  emptyText: string;
}) {
  const [state, action, pending] = useActionState(send, {
    kind: "idle",
  } as SupportFormState);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.kind === "sent") form.current?.reset();
  }, [state]);
  return (
    <div className="space-y-4" data-testid="support-thread">
      <ol className="space-y-3">
        {messages.length === 0 && <li className="text-sm text-muted">{emptyText}</li>}
        {messages.map((m) => {
          const mine = viewer === "admin" ? m.fromAdmin : !m.fromAdmin;
          return (
            <li key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${
                  mine ? "bg-accent text-white" : "border border-line bg-white text-body"
                }`}
              >
                <p className="text-xs opacity-75">
                  {m.fromAdmin ? "PropLink" : viewer === "admin" ? "Applicant" : "You"} ·{" "}
                  {time(m.createdAt)}
                </p>
                <p className="mt-1 break-words whitespace-pre-wrap">{m.body}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <form ref={form} action={action} className="space-y-2">
        {Object.entries(hidden ?? {}).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <label className="block text-sm font-medium text-primary">
          {viewer === "admin" ? "Reply" : "Message PropLink"}
          <textarea
            name="body"
            rows={3}
            maxLength={4000}
            required
            className="mt-1 w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-sm focus:border-accent focus:outline-none"
          />
        </label>
        <div className="flex items-center gap-3">
          <button
            disabled={pending}
            className="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            {pending ? "Sending…" : "Send"}
          </button>
          {state.kind === "error" && (
            <p role="alert" className="text-sm text-danger">
              {state.message}
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
