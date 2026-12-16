"use client";

import { useActionState, useState } from "react";

import { siteVisitAction, type FormState } from "../actions";
import { BUTTON, CHOICE, DANGER_SM, INPUT, LABEL, SECONDARY_SM } from "../ui";

const IDLE: FormState = { kind: "idle" };

function Feedback({ state, saved }: { state: FormState; saved: string }) {
  if (state.kind === "error") {
    return (
      <p role="alert" className="text-sm text-danger">
        {state.message}
      </p>
    );
  }
  if (state.kind === "saved") {
    return (
      <p role="status" className="text-sm text-success">
        {saved}
      </p>
    );
  }
  return null;
}

function Hidden({ listingId, visitId }: { listingId: string; visitId: string }) {
  return (
    <>
      <input type="hidden" name="listingId" value={listingId} />
      <input type="hidden" name="visitId" value={visitId} />
    </>
  );
}

/**
 * Accept one suggested time (which shares the full address with this agent
 * only, OD-36) or decline.
 */
export function RespondToVisit({
  listingId,
  visitId,
  agentName,
  slots,
}: {
  listingId: string;
  visitId: string;
  agentName: string;
  slots: { iso: string; label: string }[];
}) {
  const [state, action, pending] = useActionState(siteVisitAction, IDLE);
  const [declining, setDeclining] = useState(false);
  if (slots.length === 0) {
    return (
      <p className="text-sm text-muted">
        All the suggested times have passed. The request will expire.
      </p>
    );
  }
  if (declining) {
    return (
      <form action={action} className="space-y-3">
        <Hidden listingId={listingId} visitId={visitId} />
        <label htmlFor={`decline-${visitId}`} className={LABEL}>
          Reason (optional, the agent sees it)
        </label>
        <input
          id={`decline-${visitId}`}
          name="reason"
          maxLength={500}
          className={INPUT}
        />
        <div className="flex gap-3">
          <button
            type="submit"
            name="intent"
            value="decline"
            disabled={pending}
            className={DANGER_SM}
          >
            Decline visit
          </button>
          <button
            type="button"
            onClick={() => setDeclining(false)}
            className={SECONDARY_SM}
          >
            Back
          </button>
        </div>
        <Feedback state={state} saved="Declined." />
      </form>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <Hidden listingId={listingId} visitId={visitId} />
      <fieldset className="space-y-2">
        <legend className={`${LABEL} mb-1`}>Choose a time (UK time)</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {slots.map((slot, index) => (
            <label key={slot.iso} className={`${CHOICE} py-2.5`}>
              <input
                className="accent-accent"
                type="radio"
                name="slot"
                value={slot.iso}
                required
                defaultChecked={index === 0}
              />
              {slot.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-1">
        <label htmlFor={`notes-${visitId}`} className={LABEL}>
          Access notes (optional)
        </label>
        <textarea
          id={`notes-${visitId}`}
          name="accessNotes"
          rows={2}
          maxLength={500}
          placeholder="e.g. Keys are in the key safe; the side gate sticks."
          className={INPUT}
        />
        <p className="text-xs text-muted">
          Only this agent sees them. Contact details are removed: use Messages.
        </p>
      </div>
      <p className="rounded-2xl border border-warning/30 bg-warning/5 p-3 text-sm text-body">
        Accepting shares the full address with <strong>{agentName}</strong>, and only with
        them. You can cancel later, which takes it away again.
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          name="intent"
          value="accept"
          disabled={pending}
          className={BUTTON}
        >
          {pending ? "Saving…" : "Accept and share the address"}
        </button>
        <button type="button" onClick={() => setDeclining(true)} className={SECONDARY_SM}>
          Decline
        </button>
      </div>
      <Feedback state={state} saved="Visit confirmed. The agent has been told." />
    </form>
  );
}

/** Cancel a requested or confirmed visit, or dispute one marked as done. */
export function VisitFollowUp({
  listingId,
  visitId,
  kind,
}: {
  listingId: string;
  visitId: string;
  kind: "cancel" | "dispute";
}) {
  const [state, action, pending] = useActionState(siteVisitAction, IDLE);
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={kind === "cancel" ? DANGER_SM : SECONDARY_SM}
      >
        {kind === "cancel" ? "Cancel visit" : "This visit didn't happen"}
      </button>
    );
  }
  return (
    <form
      action={action}
      role="alertdialog"
      aria-labelledby={`${kind}-${visitId}`}
      className="space-y-3 rounded-2xl border border-danger/30 bg-danger/5 p-4"
    >
      <Hidden listingId={listingId} visitId={visitId} />
      <p id={`${kind}-${visitId}`} className="text-sm font-semibold text-primary">
        {kind === "cancel"
          ? "Cancel this visit? The agent loses access to the full address."
          : "Tell PropLink what happened. An Admin will look into it; until then the agent can't send a proposal on this visit."}
      </p>
      <textarea
        name="reason"
        rows={2}
        maxLength={kind === "cancel" ? 500 : 1000}
        required={kind === "dispute"}
        minLength={kind === "dispute" ? 10 : undefined}
        aria-label={kind === "cancel" ? "Reason (optional)" : "What happened"}
        placeholder={kind === "cancel" ? "Reason (optional)" : "What happened"}
        className={INPUT}
      />
      <div className="flex gap-3">
        <button
          type="submit"
          name="intent"
          value={kind}
          disabled={pending}
          className="rounded-full bg-danger px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          {kind === "cancel" ? "Cancel visit" : "Send to PropLink"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className={SECONDARY_SM}>
          Back
        </button>
      </div>
      <Feedback
        state={state}
        saved={kind === "cancel" ? "Visit cancelled." : "Sent to PropLink."}
      />
    </form>
  );
}
