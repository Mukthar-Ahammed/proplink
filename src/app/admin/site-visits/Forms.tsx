"use client";

import { useActionState } from "react";

import {
  resolveVisitAction,
  saveVisitSettingsAction,
  type VisitAdminState,
} from "./actions";

const IDLE: VisitAdminState = { kind: "idle" };
const INPUT =
  "w-full rounded-2xl border border-line bg-white px-3 py-2 text-sm text-body focus:border-accent focus:outline-none";
const BUTTON =
  "rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60";

function Feedback({ state }: { state: VisitAdminState }) {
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

/** Decide a disputed visit with a written reason (ADR-084). */
export function ResolveVisitForm({ visitId }: { visitId: string }) {
  const [state, action, pending] = useActionState(resolveVisitAction, IDLE);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="visitId" value={visitId} />
      <label className="block space-y-1 text-sm font-medium text-primary">
        Decision, shown to both sides
        <textarea
          name="resolution"
          rows={2}
          required
          minLength={10}
          maxLength={1000}
          className={INPUT}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          name="outcome"
          value="COMPLETED"
          disabled={pending}
          className={BUTTON}
        >
          The visit took place
        </button>
        <button
          type="submit"
          name="outcome"
          value="NO_SHOW"
          disabled={pending}
          className="rounded-xl bg-danger px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          It did not: withdraw the agent&apos;s proposal
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

const FIELDS = [
  ["maxOpenPerListing", "Agents with an open visit per property", 1, 20],
  ["maxOpenPerAgent", "Open visit requests per agent", 1, 50],
  ["minNoticeHours", "Minimum notice (hours)", 1, 168],
  ["maxDaysAhead", "Furthest ahead (days)", 1, 90],
  ["disputeWindowHours", "Landlord's dispute window (hours)", 24, 336],
] as const;

export function VisitSettingsForm({
  values,
}: {
  values: Record<(typeof FIELDS)[number][0], number>;
}) {
  const [state, action, pending] = useActionState(saveVisitSettingsAction, IDLE);
  return (
    <form action={action} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FIELDS.map(([name, label, min, max]) => (
          <label key={name} className="block space-y-1 text-sm font-medium text-primary">
            {label}
            <input
              name={name}
              type="number"
              min={min}
              max={max}
              required
              defaultValue={values[name]}
              className={INPUT}
            />
          </label>
        ))}
      </div>
      <button type="submit" disabled={pending} className={BUTTON}>
        {pending ? "Saving…" : "Save rules"}
      </button>
      <Feedback state={state} />
    </form>
  );
}
