"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";

import type { CallsPanelData, CallView } from "@/services/calls/calls";

import { callAction, type CallFormState } from "./callActions";

const whenFormat = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const button =
  "rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium text-primary hover:bg-surface disabled:opacity-50";
const primary =
  "rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-50";
const field = "rounded-lg border border-line bg-white px-2 py-1.5 text-sm text-body";

const PHASE: Record<CallView["phase"], string> = {
  requested: "Waiting for an answer",
  upcoming: "Booked",
  joinable: "Join now",
  completed: "Took place",
  missed: "Missed",
  expired: "Not answered in time",
  declined: "Declined",
  cancelled: "Cancelled",
};

/** Shown in the reader's own time zone, so it differs from the server's. */
function When({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {whenFormat.format(new Date(iso))}
    </time>
  );
}

/** The browser's local date and time, sent to the server as an instant. */
function withInstant(action: (data: FormData) => void) {
  return (data: FormData) => {
    const local = String(data.get("localTime") ?? "");
    const date = local ? new Date(local) : null;
    data.set("startsAt", date && !Number.isNaN(date.getTime()) ? date.toISOString() : "");
    action(data);
  };
}

function TimeFields() {
  return (
    <>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        Date and time
        <input type="datetime-local" name="localTime" required className={field} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        Length
        <select name="durationMinutes" defaultValue="30" className={field}>
          <option value="15">15 minutes</option>
          <option value="30">30 minutes</option>
          <option value="45">45 minutes</option>
          <option value="60">60 minutes</option>
        </select>
      </label>
    </>
  );
}

/**
 * Booked calls for one chat (ADR-105; Brief v3.0 §9). Request, accept,
 * propose another time, join inside the window, then record whether a
 * decision was made and post the written summary. The server decides
 * everything; this only shows what it allows.
 */
export function CallsPanel({
  threadId,
  data,
}: {
  threadId: string;
  data: CallsPanelData;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<CallFormState, FormData>(callAction, {
    message: null,
  });

  // The join button and the other person's answers appear without a reload.
  useEffect(() => {
    const timer = window.setInterval(() => router.refresh(), 30_000);
    return () => window.clearInterval(timer);
  }, [router]);

  if (!data.enabled && data.calls.length === 0) return null;

  const live = data.calls.filter(
    (call) =>
      ["requested", "upcoming", "joinable"].includes(call.phase) ||
      call.askDecision ||
      call.summaryDueFromMe ||
      call.summaryDueFromThem,
  );
  const past = data.calls.filter((call) => !live.includes(call)).slice(-3);
  const hasOpen = data.calls.some((call) =>
    ["requested", "upcoming", "joinable"].includes(call.phase),
  );
  const { limit, used } = data.allowance;

  return (
    <section
      aria-label="Calls"
      data-testid="calls-panel"
      className="space-y-3 rounded-2xl border border-line bg-white p-4 text-sm"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-primary">Calls</h3>
        <p className="text-xs text-muted">
          {limit === null
            ? "Calls are booked here; no phone numbers are shared."
            : `${used} of ${limit} calls used this month. A call counts only when you both join.`}
        </p>
      </div>

      {live.length > 0 && (
        <ul className="space-y-3">
          {live.map((call) => (
            <li
              key={call.id}
              data-testid="call-row"
              className="space-y-2 rounded-xl border border-line bg-surface p-3"
            >
              <p className="text-body">
                <strong className="text-primary">
                  <When iso={call.startsAt} />
                </strong>{" "}
                · {call.durationMinutes} minutes · {PHASE[call.phase]}
              </p>

              {call.phase === "requested" && call.proposedByMe && (
                <form action={action} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="threadId" value={threadId} />
                  <input type="hidden" name="callId" value={call.id} />
                  <span className="text-muted">You proposed this time.</span>
                  <button
                    name="intent"
                    value="decline"
                    disabled={pending}
                    className={button}
                  >
                    Withdraw
                  </button>
                </form>
              )}

              {call.phase === "requested" && !call.proposedByMe && (
                <>
                  <form action={action} className="flex flex-wrap gap-2">
                    <input type="hidden" name="threadId" value={threadId} />
                    <input type="hidden" name="callId" value={call.id} />
                    <button
                      name="intent"
                      value="accept"
                      disabled={pending}
                      className={primary}
                    >
                      Accept
                    </button>
                    <button
                      name="intent"
                      value="decline"
                      disabled={pending}
                      className={button}
                    >
                      Decline
                    </button>
                  </form>
                  <details>
                    <summary className="cursor-pointer text-accent">
                      Propose another time
                    </summary>
                    <form
                      action={withInstant(action)}
                      className="mt-2 flex flex-wrap items-end gap-2"
                    >
                      <input type="hidden" name="threadId" value={threadId} />
                      <input type="hidden" name="callId" value={call.id} />
                      <input type="hidden" name="intent" value="propose" />
                      <TimeFields />
                      <button disabled={pending} className={button}>
                        Propose
                      </button>
                    </form>
                  </details>
                </>
              )}

              {(call.phase === "upcoming" || call.phase === "joinable") && (
                <form action={action} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="threadId" value={threadId} />
                  <input type="hidden" name="callId" value={call.id} />
                  <button
                    name="intent"
                    value="join"
                    disabled={pending || call.phase !== "joinable"}
                    className={primary}
                  >
                    Join call
                  </button>
                  {call.phase === "upcoming" ? (
                    <span className="text-muted">
                      Opens at <When iso={call.joinOpensAt} />, 5 minutes before.
                    </span>
                  ) : (
                    <span className="text-muted">
                      Open until <When iso={call.joinClosesAt} />.
                      {call.theyJoined ? " The other person has joined." : ""}
                    </span>
                  )}
                  {!call.youJoined && !call.theyJoined && (
                    <button
                      name="intent"
                      value="decline"
                      disabled={pending}
                      className={button}
                    >
                      Cancel call
                    </button>
                  )}
                </form>
              )}

              {call.askDecision && (
                <form action={action} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="threadId" value={threadId} />
                  <input type="hidden" name="callId" value={call.id} />
                  <span className="text-body">Did this call produce a decision?</span>
                  <button
                    name="intent"
                    value="decision_yes"
                    disabled={pending}
                    className={button}
                  >
                    Yes
                  </button>
                  <button
                    name="intent"
                    value="decision_no"
                    disabled={pending}
                    className={button}
                  >
                    No
                  </button>
                </form>
              )}

              {call.summaryDueFromMe && (
                <form action={action} className="space-y-2">
                  <input type="hidden" name="threadId" value={threadId} />
                  <input type="hidden" name="callId" value={call.id} />
                  <input type="hidden" name="intent" value="summary" />
                  <label className="block font-medium text-primary">
                    Write what was decided. It is posted to this chat as the record.
                    <textarea
                      name="summary"
                      required
                      minLength={20}
                      maxLength={3500}
                      rows={3}
                      className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm font-normal text-body"
                    />
                  </label>
                  <button disabled={pending} className={primary}>
                    Post summary
                  </button>
                </form>
              )}
              {call.summaryDueFromThem && (
                <p className="text-muted">
                  A decision was made. The other person will post the written summary
                  here.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {past.length > 0 && (
        <ul className="space-y-1 text-xs text-muted">
          {past.map((call) => (
            <li key={call.id}>
              <When iso={call.startsAt} /> · {PHASE[call.phase]}
              {call.summaryPosted ? " · summary in the chat" : ""}
            </li>
          ))}
        </ul>
      )}

      {data.canBook && !hasOpen && (
        <details>
          <summary className="cursor-pointer font-medium text-accent">
            Book a call
          </summary>
          <form
            action={withInstant(action)}
            className="mt-2 flex flex-wrap items-end gap-2"
          >
            <input type="hidden" name="threadId" value={threadId} />
            <input type="hidden" name="intent" value="request" />
            <TimeFields />
            <button disabled={pending} className={primary}>
              Request call
            </button>
          </form>
          <p className="mt-2 text-xs text-muted">
            The other person accepts or proposes another time. Calls are not recorded.
          </p>
        </details>
      )}

      {state.message && (
        <p role="status" className={state.ok ? "text-success" : "text-danger"}>
          {state.message}
        </p>
      )}
    </section>
  );
}
