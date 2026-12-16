"use client";

import { useActionState, useState } from "react";

import { prepareAgreementAction } from "@/components/projects/agreementActions";
import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";

const IDLE: ProjectFormState = { kind: "idle" };

/** ADR-101: the project agreement and the four pair agreements of Brief §4 step 10. */
const KINDS: { value: string; label: string }[] = [
  { value: "PROJECT", label: "Project agreement: all parties, profit shares" },
  { value: "LANDLORD_AGENT", label: "Landlord and Agent" },
  { value: "LANDLORD_INVESTOR", label: "Landlord and investors" },
  { value: "AGENT_INVESTOR", label: "Agent and investors" },
  { value: "INVESTOR_CO_INVESTOR", label: "Lead Investor and Co-Investors" },
];
const input =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

/**
 * The Solicitor prepares an agreement (Phase 4 Task 6): the PDF goes through
 * the secure upload pipeline (scanned, private) first; the parties default
 * to every live pledge, the Agent, and the Landlord in a JV.
 */
export function PrepareAgreementForm({
  projectId,
  path,
  isJointVenture,
  approvedDrafts = [],
}: {
  projectId: string;
  path: string;
  isJointVenture: boolean;
  /** ADR-106: approved drafts not yet used; one can stand in for the upload. */
  approvedDrafts?: { id: string; kind: string; label: string }[];
}) {
  const [state, action, pending] = useActionState(prepareAgreementAction, IDLE);
  const [fileId, setFileId] = useState("");
  const [chosenKind, setKind] = useState("PROJECT");
  const [draftId, setDraftId] = useState("");
  const draft = approvedDrafts.find((item) => item.id === draftId);
  const kind = draft?.kind ?? chosenKind;
  const project = kind === "PROJECT";
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);

  async function upload(file: File) {
    setUploadStatus("Uploading and scanning…");
    setFileId("");
    try {
      const response = await fetch("/api/uploads/files", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/pdf",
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
        setUploadStatus(body.error ?? "Upload failed. Please try again.");
        return;
      }
      setFileId(body.fileId);
      setUploadStatus("Uploaded and scanned.");
    } catch {
      setUploadStatus("Upload failed. Please try again.");
    }
  }

  return (
    <form action={action} className="space-y-3" data-testid="prepare-agreement">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="path" value={path} />
      <input type="hidden" name="draftFileId" value={fileId} />
      <input type="hidden" name="draftId" value={draftId} />
      {draft && <input type="hidden" name="kind" value={draft.kind} />}
      {approvedDrafts.length > 0 && (
        <label className="block text-sm font-medium text-primary">
          Document
          <select
            value={draftId}
            onChange={(event) => setDraftId(event.target.value)}
            className={input}
            data-testid="prepare-document"
          >
            <option value="">Upload a PDF</option>
            {approvedDrafts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block text-sm font-medium text-primary" hidden={Boolean(draft)}>
        Agreement PDF
        <input
          type="file"
          accept="application/pdf"
          required={!draft}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
          className="mt-1 block text-sm"
        />
        {uploadStatus && (
          <span className="mt-1 block text-xs font-normal text-muted" role="status">
            {uploadStatus}
          </span>
        )}
      </label>
      <label className="block text-sm font-medium text-primary">
        Kind of agreement
        <select
          name="kind"
          disabled={Boolean(draft)}
          value={kind}
          onChange={(event) => setKind(event.target.value)}
          className={input}
        >
          {KINDS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-xs font-normal text-muted">
          Profit shares, the Agent&apos;s sales fee and settlement come from the project
          agreement; the pair agreements are signed between those parties only.
        </span>
      </label>
      <label className="block text-sm font-medium text-primary">
        Title
        <input name="title" required maxLength={200} className={input} />
      </label>
      {project && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium text-primary">
            Agent&apos;s sales fee (% of sale price)
            <input name="agentFeePercent" inputMode="decimal" className={input} />
          </label>
          <label className="block text-sm font-medium text-primary">
            or a fixed sales fee (£)
            <input name="agentFeeFixed" inputMode="decimal" className={input} />
          </label>
          <p className="text-xs text-muted sm:col-span-2">
            Leave both blank to use the fee in the Agent&apos;s chosen proposal. The
            Agent&apos;s profit bonus is their share below.
          </p>
        </div>
      )}
      <label className="block text-sm font-medium text-primary">
        Loss allocation, as written in the agreement
        <textarea name="lossAllocation" required rows={3} className={input} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-primary">
          Cancellation payment (£, optional)
          <input name="cancellationPayment" inputMode="decimal" className={input} />
        </label>
        {project && (
          <label className="flex items-end gap-2 pb-2 text-sm text-primary">
            <input
              type="checkbox"
              name="includeLandlord"
              defaultChecked={isJointVenture}
              disabled={isJointVenture}
            />
            The Landlord is a party
          </label>
        )}
      </div>
      <label className="block text-sm font-medium text-primary">
        Cancellation terms (optional)
        <textarea name="cancellationTerms" rows={2} className={input} />
      </label>
      <label className="block text-sm font-medium text-primary">
        Other terms (optional)
        <textarea name="otherTerms" rows={2} className={input} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          disabled={pending || (!fileId && !draft)}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          {pending ? "Preparing…" : "Prepare draft"}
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
      </div>
    </form>
  );
}
