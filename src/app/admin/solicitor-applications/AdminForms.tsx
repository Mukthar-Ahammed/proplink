"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";

import {
  attachForApplicantAction,
  decideApplicationAction,
  decideFeeScheduleAction,
  openDocumentAction,
  type AdminSolicitorState,
} from "./actions";

const IDLE: AdminSolicitorState = { kind: "idle" };
const INPUT =
  "w-full rounded-xl border border-line bg-white px-3 py-2 text-sm focus:border-accent focus:outline-none";
const PRIMARY =
  "rounded-full bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60";
const SECONDARY =
  "rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold text-primary disabled:opacity-60";

function Feedback({ state }: { state: AdminSolicitorState }) {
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

export function DecideApplicationForm({ applicationId }: { applicationId: string }) {
  const [state, action, pending] = useActionState(decideApplicationAction, IDLE);
  return (
    <form action={action} className="space-y-3" data-testid="decide-application">
      <input type="hidden" name="applicationId" value={applicationId} />
      <label className="block text-sm font-medium text-primary">
        Note to the applicant (needed to ask for changes or refuse)
        <textarea name="note" rows={3} maxLength={1000} className={`${INPUT} mt-1`} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button name="decision" value="approve" disabled={pending} className={PRIMARY}>
          Approve
        </button>
        <button name="decision" value="changes" disabled={pending} className={SECONDARY}>
          Ask for changes
        </button>
        <button name="decision" value="reject" disabled={pending} className={SECONDARY}>
          Refuse
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

export function DecideFeeScheduleForm({ scheduleId }: { scheduleId: string }) {
  const [state, action, pending] = useActionState(decideFeeScheduleAction, IDLE);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="scheduleId" value={scheduleId} />
      <input
        name="note"
        maxLength={1000}
        placeholder="Note (needed to refuse)"
        aria-label="Note"
        className={INPUT}
      />
      <div className="flex gap-2">
        <button name="decision" value="approve" disabled={pending} className={PRIMARY}>
          Approve fees
        </button>
        <button name="decision" value="reject" disabled={pending} className={SECONDARY}>
          Refuse
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

export function OpenDocument({ documentId }: { documentId: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className="text-sm font-semibold text-accent"
        onClick={async () => {
          const result = await openDocumentAction(documentId);
          if (result.ok) window.location.assign(result.url);
          else setError(result.error);
        }}
      >
        Open
      </button>
      {error && <span className="text-xs text-danger">{error}</span>}
    </span>
  );
}

export function UploadForApplicant({
  applicationId,
  kinds,
}: {
  applicationId: string;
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
        setStatus(body.error ?? "Upload failed.");
        return;
      }
      const attached = await attachForApplicantAction(applicationId, kind, body.fileId);
      setStatus(
        attached.ok
          ? "Added. Delete the email it came in."
          : (attached.error ?? "Could not add it."),
      );
      if (attached.ok) router.refresh();
    } catch {
      setStatus("Upload failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      <select
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        aria-label="Document type"
        className={INPUT + " w-auto"}
      >
        {kinds.map((k) => (
          <option key={k.value} value={k.value}>
            {k.label}
          </option>
        ))}
      </select>
      <input
        type="file"
        accept="application/pdf,image/png,image/jpeg,image/webp"
        disabled={busy}
        aria-label="File"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
          event.target.value = "";
        }}
        className="text-sm"
      />
      {status && <p className="w-full text-sm text-muted">{status}</p>}
    </div>
  );
}
