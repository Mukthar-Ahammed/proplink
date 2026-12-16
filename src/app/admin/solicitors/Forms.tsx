"use client";

import { useActionState } from "react";

import {
  addFirmAction,
  approveFirmAction,
  firmStatusAction,
  updateFirmAction,
  type FirmFormState,
} from "./actions";

const IDLE: FirmFormState = { kind: "idle" };
const INPUT =
  "w-full rounded-2xl border border-line bg-white px-3 py-2 text-sm text-body focus:border-accent focus:outline-none";
const BUTTON =
  "rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60";
const LABEL = "block space-y-1 text-sm font-medium text-primary";

function Feedback({ state }: { state: FirmFormState }) {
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

export type FirmDetails = {
  name: string;
  sraNumber: string;
  officeAddress: string;
  contactEmail: string;
  insuranceRenewsOn: string;
};

function DetailFields({ values }: { values?: FirmDetails }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={LABEL}>
        Firm name
        <input
          name="name"
          required
          minLength={2}
          maxLength={200}
          defaultValue={values?.name}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        SRA number
        <input
          name="sraNumber"
          inputMode="numeric"
          pattern="[0-9 ]{4,10}"
          maxLength={10}
          defaultValue={values?.sraNumber}
          className={INPUT}
        />
      </label>
      <label className={`${LABEL} sm:col-span-2`}>
        Office address
        <input
          name="officeAddress"
          maxLength={300}
          defaultValue={values?.officeAddress}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Contact email
        <input
          name="contactEmail"
          type="email"
          maxLength={320}
          defaultValue={values?.contactEmail}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Professional indemnity insurance renews on
        <input
          name="insuranceRenewsOn"
          type="date"
          defaultValue={values?.insuranceRenewsOn}
          className={INPUT}
        />
      </label>
    </div>
  );
}

/** Add a firm; it starts unchecked. */
export function AddFirmForm() {
  const [state, action, pending] = useActionState(addFirmAction, IDLE);
  return (
    <form action={action} className="space-y-3" data-testid="add-firm-form">
      <DetailFields />
      <button type="submit" disabled={pending} className={BUTTON}>
        Add firm
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function EditFirmForm({
  firmId,
  values,
}: {
  firmId: string;
  values: FirmDetails;
}) {
  const [state, action, pending] = useActionState(updateFirmAction, IDLE);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="firmId" value={firmId} />
      <DetailFields values={values} />
      <button type="submit" disabled={pending} className={BUTTON}>
        Save details
      </button>
      <Feedback state={state} />
    </form>
  );
}

/** Approve (or reinstate) after checking the SRA register. */
export function ApproveFirmForm({
  firmId,
  reinstate,
  insuranceRenewsOn,
}: {
  firmId: string;
  reinstate: boolean;
  insuranceRenewsOn: string;
}) {
  const [state, action, pending] = useActionState(approveFirmAction, IDLE);
  return (
    <form action={action} className="space-y-3" data-testid="approve-firm-form">
      <input type="hidden" name="firmId" value={firmId} />
      <label className="flex items-start gap-2 text-sm text-body">
        <input type="checkbox" name="registerChecked" required className="mt-1" />
        <span>
          I checked this firm on the SRA register today: the name and number match, it is
          authorised, and I noted any conditions below.
        </span>
      </label>
      <label className={LABEL}>
        What you checked
        <textarea
          name="checkNote"
          rows={2}
          required
          minLength={3}
          maxLength={1000}
          placeholder="SRA register: authorised, no conditions. Insurance certificate seen."
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Insurance renews on (if you saw the certificate)
        <input
          name="insuranceRenewsOn"
          type="date"
          defaultValue={insuranceRenewsOn}
          className={INPUT}
        />
      </label>
      <button type="submit" disabled={pending} className={BUTTON}>
        {reinstate ? "Reinstate firm" : "Approve firm"}
      </button>
      <Feedback state={state} />
    </form>
  );
}

export function FirmStatusForm({
  firmId,
  intent,
}: {
  firmId: string;
  intent: "suspend" | "remove";
}) {
  const [state, action, pending] = useActionState(firmStatusAction, IDLE);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="firmId" value={firmId} />
      <input type="hidden" name="intent" value={intent} />
      <label className={LABEL}>
        Reason (kept in the audit log)
        <input name="reason" required minLength={3} maxLength={500} className={INPUT} />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="rounded-xl bg-danger px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
      >
        {intent === "remove" ? "Remove from the panel" : "Suspend firm"}
      </button>
      <Feedback state={state} />
    </form>
  );
}
