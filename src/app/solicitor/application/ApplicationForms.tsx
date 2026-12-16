"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";

import {
  BUTTON,
  BUTTON_SM,
  INPUT,
  LABEL,
  SECONDARY_SM,
} from "@/app/landlord/listings/ui";

import {
  attachDocumentAction,
  removeDocumentAction,
  saveApplicationAction,
  submitApplicationAction,
  submitFeeScheduleAction,
  type ApplicationFormState,
} from "./actions";

const IDLE: ApplicationFormState = { kind: "idle" };

function Feedback({ state }: { state: ApplicationFormState }) {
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

export type FirmDefaults = {
  firmName: string;
  sraFirmNumber: string;
  sraSolicitorId: string;
  officeAddress: string;
  regions: string[];
  experienceYears: string;
  workTypes: string[];
  insurerName: string;
  insuranceCover: string;
  insuranceRenewsOn: string;
};

function Field({
  id,
  label,
  defaultValue,
  disabled,
  type = "text",
  hint,
  inputMode,
}: {
  id: keyof FirmDefaults;
  label: string;
  defaultValue: string;
  disabled: boolean;
  type?: string;
  hint?: string;
  inputMode?: "numeric" | "decimal";
}) {
  return (
    <label className={LABEL} htmlFor={id}>
      {label}
      <input
        id={id}
        name={id}
        type={type}
        inputMode={inputMode}
        defaultValue={defaultValue}
        disabled={disabled}
        className={`${INPUT} mt-1`}
      />
      {hint && <span className="mt-1 block text-xs font-normal text-muted">{hint}</span>}
    </label>
  );
}

export function FirmDetailsForm({
  defaults,
  editable,
  regions,
  workTypes,
}: {
  defaults: FirmDefaults;
  editable: boolean;
  regions: readonly string[];
  workTypes: readonly string[];
}) {
  const [state, action, pending] = useActionState(saveApplicationAction, IDLE);
  const disabled = !editable;
  return (
    <form action={action} className="space-y-5" data-testid="firm-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="firmName"
          label="Firm name"
          defaultValue={defaults.firmName}
          disabled={disabled}
        />
        <Field
          id="sraFirmNumber"
          label="SRA firm number"
          inputMode="numeric"
          defaultValue={defaults.sraFirmNumber}
          disabled={disabled}
        />
        <Field
          id="sraSolicitorId"
          label="Your SRA number"
          inputMode="numeric"
          defaultValue={defaults.sraSolicitorId}
          disabled={disabled}
        />
        <Field
          id="experienceYears"
          label="Years of property experience"
          inputMode="numeric"
          defaultValue={defaults.experienceYears}
          disabled={disabled}
        />
      </div>
      <Field
        id="officeAddress"
        label="Office address"
        defaultValue={defaults.officeAddress}
        disabled={disabled}
      />
      <fieldset>
        <legend className={LABEL}>Regions you cover</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {regions.map((region) => (
            <label key={region} className="flex items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                name="regions"
                value={region}
                defaultChecked={defaults.regions.includes(region)}
                disabled={disabled}
              />
              {region}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className={LABEL}>Work you do (optional)</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {workTypes.map((work) => (
            <label key={work} className="flex items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                name="workTypes"
                value={work}
                defaultChecked={defaults.workTypes.includes(work)}
                disabled={disabled}
              />
              {work}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          id="insurerName"
          label="Insurer"
          defaultValue={defaults.insurerName}
          disabled={disabled}
        />
        <Field
          id="insuranceCover"
          label="Cover (£)"
          inputMode="decimal"
          defaultValue={defaults.insuranceCover}
          disabled={disabled}
        />
        <Field
          id="insuranceRenewsOn"
          label="Renews on"
          type="date"
          defaultValue={defaults.insuranceRenewsOn}
          disabled={disabled}
        />
      </div>
      {editable && (
        <div className="flex items-center gap-3">
          <button disabled={pending} className={BUTTON_SM}>
            {pending ? "Saving…" : "Save details"}
          </button>
          <Feedback state={state} />
        </div>
      )}
    </form>
  );
}

export function DocumentUploader({
  kinds,
}: {
  kinds: { value: string; label: string }[];
}) {
  const router = useRouter();
  const [kind, setKind] = useState(kinds[0]?.value ?? "");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    setBusy(true);
    setStatus("Uploading and scanning…");
    try {
      const response = await fetch("/api/uploads/files", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
          "X-Upload-Purpose": "document",
          "X-Proplink-Request": "1",
        },
        body: file,
      });
      const body = (await response.json().catch(() => ({}))) as {
        fileId?: string;
        error?: string;
      };
      if (!response.ok || !body.fileId) {
        setStatus(body.error ?? "Upload failed. Please try again.");
        return;
      }
      const attached = await attachDocumentAction(kind, body.fileId);
      setStatus(
        attached.ok ? "Added." : (attached.error ?? "Could not add the document."),
      );
      if (attached.ok) router.refresh();
    } catch {
      setStatus("Upload failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className={LABEL}>
        Document
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className={`${INPUT} mt-1`}
          data-testid="document-kind"
        >
          {kinds.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL}>
        File (PDF or image)
        <input
          type="file"
          accept="application/pdf,image/png,image/jpeg,image/webp"
          disabled={busy}
          data-testid="document-file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
            event.target.value = "";
          }}
          className="mt-1 block text-sm"
        />
      </label>
      {status && (
        <p role="status" className="w-full text-sm text-muted">
          {status}
        </p>
      )}
    </div>
  );
}

export function RemoveDocument({ documentId }: { documentId: string }) {
  const [state, action, pending] = useActionState(removeDocumentAction, IDLE);
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="documentId" value={documentId} />
      <button disabled={pending} className={SECONDARY_SM}>
        Remove
      </button>
      {state.kind === "error" && <Feedback state={state} />}
    </form>
  );
}

export type FeeRow = { kind: "FEE" | "DISBURSEMENT"; label: string; amount: string };

export function FeeScheduleForm({ rows, slots }: { rows: FeeRow[]; slots: number }) {
  const [state, action, pending] = useActionState(submitFeeScheduleAction, IDLE);
  const filled: FeeRow[] = [
    ...rows,
    ...Array.from({ length: Math.max(0, slots - rows.length) }, () => ({
      kind: "FEE" as const,
      label: "",
      amount: "",
    })),
  ];
  return (
    <form action={action} className="space-y-4" data-testid="fee-form">
      <div className="space-y-2">
        <div className="hidden grid-cols-[9rem_1fr_9rem] gap-2 text-xs font-medium text-muted sm:grid">
          <span>Type</span>
          <span>What it covers</span>
          <span>Amount (£)</span>
        </div>
        {filled.map((row, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[9rem_1fr_9rem]">
            <select
              name={`fee-${i}-kind`}
              defaultValue={row.kind}
              aria-label={`Line ${i + 1} type`}
              className={INPUT}
            >
              <option value="FEE">Fixed fee</option>
              <option value="DISBURSEMENT">Disbursement</option>
            </select>
            <input
              name={`fee-${i}-label`}
              defaultValue={row.label}
              aria-label={`Line ${i + 1} description`}
              placeholder={i === 0 ? "e.g. Joint venture agreement" : ""}
              className={INPUT}
            />
            <input
              name={`fee-${i}-amount`}
              defaultValue={row.amount}
              inputMode="decimal"
              aria-label={`Line ${i + 1} amount`}
              className={INPUT}
            />
          </div>
        ))}
      </div>
      <label className={LABEL}>
        Note for PropLink (optional)
        <textarea name="note" rows={2} maxLength={1000} className={`${INPUT} mt-1`} />
      </label>
      <div className="flex items-center gap-3">
        <button disabled={pending} className={BUTTON_SM}>
          {pending ? "Saving…" : "Save fee schedule"}
        </button>
        <Feedback state={state} />
      </div>
    </form>
  );
}

export function SubmitApplication({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState(submitApplicationAction, IDLE);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <button disabled={disabled || pending} className={BUTTON}>
        {pending ? "Sending…" : "Send application to PropLink"}
      </button>
      <Feedback state={state} />
    </form>
  );
}
