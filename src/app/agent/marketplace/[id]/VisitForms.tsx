"use client";

import { useActionState, useState } from "react";

import {
  BUTTON,
  DANGER_SM,
  INPUT,
  LABEL,
  SECONDARY_SM,
} from "@/app/landlord/listings/ui";

import { requestVisitAction, visitAction, type ProposalState } from "../actions";

const IDLE: ProposalState = { kind: "idle" };

function Feedback({ state }: { state: ProposalState }) {
  if (state.kind === "idle") return null;
  return (
    <p
      role={state.kind === "error" ? "alert" : "status"}
      className={state.kind === "error" ? "text-sm text-danger" : "text-sm text-success"}
    >
      {state.message}
    </p>
  );
}

/**
 * Ask to visit (ADR-084): one to three times in UK time. The server checks the
 * notice period, the 30-day window and the 08:00-19:00 hours.
 */
export function RequestVisitForm({
  listingId,
  min,
  max,
}: {
  listingId: string;
  /** datetime-local bounds in UK time, as hints; the server decides. */
  min: string;
  max: string;
}) {
  const [state, action, pending] = useActionState(requestVisitAction, IDLE);
  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="listingId" value={listingId} />
      <fieldset className="space-y-3">
        <legend className={`${LABEL} mb-1`}>Suggest up to three times (UK time)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="space-y-1">
              <label htmlFor={`slot-${n}`} className="text-xs text-muted">
                {n === 1 ? "First choice" : `Option ${n} (optional)`}
              </label>
              <input
                id={`slot-${n}`}
                name="slot"
                type="datetime-local"
                required={n === 1}
                min={min}
                max={max}
                step={900}
                className={INPUT}
              />
            </div>
          ))}
        </div>
        <p className="text-xs text-muted">
          Between 08:00 and 19:00, at least a day ahead. The landlord picks one.
        </p>
      </fieldset>
      <div className="space-y-1">
        <label htmlFor="visit-message" className={LABEL}>
          Note to the landlord (optional)
        </label>
        <textarea
          id="visit-message"
          name="message"
          rows={3}
          maxLength={500}
          placeholder="e.g. I'd like to check the roof and the rear extension."
          className={INPUT}
        />
        <p className="text-xs text-muted">
          Contact details are removed. Use Messages to talk to the landlord.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={pending} className={BUTTON}>
          {pending ? "Sending…" : "Request a visit"}
        </button>
        <Feedback state={state} />
      </div>
    </form>
  );
}

/** Mark as visited (after the time starts) or cancel, with a reason. */
export function VisitControls({
  listingId,
  visitId,
  canMarkDone,
  canCancel,
}: {
  listingId: string;
  visitId: string;
  canMarkDone: boolean;
  canCancel: boolean;
}) {
  const [state, action, pending] = useActionState(visitAction, IDLE);
  const [cancelling, setCancelling] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        {canMarkDone && (
          <form action={action}>
            <input type="hidden" name="listingId" value={listingId} />
            <input type="hidden" name="visitId" value={visitId} />
            <button
              type="submit"
              name="intent"
              value="done"
              disabled={pending}
              className={BUTTON}
            >
              I&apos;ve visited the property
            </button>
          </form>
        )}
        {canCancel && !cancelling && (
          <button type="button" onClick={() => setCancelling(true)} className={DANGER_SM}>
            Cancel visit
          </button>
        )}
      </div>
      {cancelling && (
        <form
          action={action}
          role="alertdialog"
          aria-labelledby={`cancel-${visitId}`}
          className="space-y-3 rounded-2xl border border-danger/30 bg-danger/5 p-4"
        >
          <input type="hidden" name="listingId" value={listingId} />
          <input type="hidden" name="visitId" value={visitId} />
          <p id={`cancel-${visitId}`} className="text-sm font-semibold text-primary">
            Cancel this visit? You lose access to the full address.
          </p>
          <input
            name="reason"
            maxLength={500}
            placeholder="Reason (optional)"
            aria-label="Reason (optional)"
            className={INPUT}
          />
          <div className="flex gap-3">
            <button
              type="submit"
              name="intent"
              value="cancel"
              disabled={pending}
              className="rounded-full bg-danger px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
            >
              Cancel visit
            </button>
            <button
              type="button"
              onClick={() => setCancelling(false)}
              className={SECONDARY_SM}
            >
              Keep it
            </button>
          </div>
        </form>
      )}
      <Feedback state={state} />
    </div>
  );
}
