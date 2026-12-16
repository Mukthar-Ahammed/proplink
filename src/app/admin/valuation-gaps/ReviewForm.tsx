"use client";

import { useActionState } from "react";

import { reviewGapAction, type GapReviewState } from "./actions";

const IDLE: GapReviewState = { kind: "idle" };

/** Mark a valuation-gap alert as reviewed, with an optional note (ADR-093). */
export function ReviewGapForm({ alertId }: { alertId: string }) {
  const [state, action, pending] = useActionState(reviewGapAction, IDLE);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="alertId" value={alertId} />
      <label className="block space-y-1 text-sm font-medium text-primary">
        Note (optional, e.g. RICS surveyor booked)
        <input
          name="note"
          maxLength={1000}
          className="w-full rounded-2xl border border-line bg-white px-3 py-2 text-sm text-body focus:border-accent focus:outline-none"
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Saving…" : "Mark as reviewed"}
      </button>
      {state.kind !== "idle" && (
        <p
          role={state.kind === "error" ? "alert" : "status"}
          className={
            state.kind === "error" ? "text-sm text-danger" : "text-sm text-success"
          }
        >
          {state.message}
        </p>
      )}
    </form>
  );
}
