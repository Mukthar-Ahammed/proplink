"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Spinner } from "@/components/ui/spinner";
import {
  submitLeadProposalAction,
  type LeadProposalInput,
} from "@/app/investor/projects/leadActions";

const field =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

/**
 * The Lead's sealed proposal (Brief v3.0 §4 step 7, ADR-097): plan, budget,
 * timeline, the profit share offered to Co-Investors and proof of funds.
 * The property price is fixed and not part of it. The proof goes through
 * the scanned upload route first; the proposal then refers to it by id.
 */
export function LeadProposalForm({
  projectId,
  initial,
}: {
  projectId: string;
  initial: LeadProposalInput | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);

  async function upload(file: File): Promise<string | null> {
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
      setStatus({ ok: false, message: body.error ?? "Upload failed. Please try again." });
      return null;
    }
    return body.fileId;
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get("proof");
    setBusy(true);
    setStatus(null);
    try {
      let proofFileId = initial?.proofFileId ?? "";
      if (file instanceof File && file.size > 0) {
        setStatus({ ok: true, message: "Uploading and scanning your proof of funds…" });
        const uploaded = await upload(file);
        if (!uploaded) return;
        proofFileId = uploaded;
      }
      if (!proofFileId) {
        setStatus({ ok: false, message: "Upload your proof of funds" });
        return;
      }
      const result = await submitLeadProposalAction(projectId, {
        plan: String(form.get("plan") ?? ""),
        budget: String(form.get("budget") ?? ""),
        timelineWeeks: String(form.get("timelineWeeks") ?? ""),
        coInvestorSharePercent: String(form.get("coInvestorSharePercent") ?? ""),
        proofFileId,
      });
      setStatus(
        result.ok
          ? { ok: true, message: initial ? "Proposal updated." : "Proposal sent." }
          : { ok: false, message: result.error },
      );
      if (result.ok) router.refresh();
    } catch {
      setStatus({ ok: false, message: "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" data-testid="lead-proposal-form">
      <label className="block text-sm font-medium text-primary">
        Your plan
        <textarea
          name="plan"
          required
          minLength={20}
          maxLength={5000}
          rows={5}
          defaultValue={initial?.plan}
          className={field}
          placeholder="What you will do with the property, and how you will sell or let it"
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm font-medium text-primary">
          Works budget (£)
          <input
            name="budget"
            required
            inputMode="decimal"
            pattern="\d{1,9}(\.\d{1,2})?"
            defaultValue={initial?.budget}
            className={field}
          />
        </label>
        <label className="block text-sm font-medium text-primary">
          Timeline (weeks)
          <input
            name="timelineWeeks"
            type="number"
            required
            min={1}
            max={260}
            defaultValue={initial?.timelineWeeks}
            className={field}
          />
        </label>
        <label className="block text-sm font-medium text-primary">
          Profit share to co-investors (%)
          <input
            name="coInvestorSharePercent"
            type="number"
            required
            min={0}
            max={100}
            step="0.01"
            defaultValue={initial?.coInvestorSharePercent}
            className={field}
          />
        </label>
      </div>
      <label className="block text-sm font-medium text-primary">
        Proof of funds {initial ? "(upload only to replace the one you sent)" : ""}
        <input
          name="proof"
          type="file"
          required={!initial}
          accept="application/pdf,image/jpeg,image/png"
          className="mt-1 block w-full text-sm text-body"
        />
        <span className="mt-1 block text-xs font-normal text-muted">
          A bank or lender letter dated in the last 30 days. PropLink checks it; other
          investors never see it. A new file must be checked again.
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-60"
        >
          {busy && <Spinner />}
          {initial ? "Update proposal" : "Send sealed proposal"}
        </button>
        {status && (
          <p
            role="status"
            className={status.ok ? "text-sm text-success" : "text-sm text-danger"}
          >
            {status.message}
          </p>
        )}
      </div>
    </form>
  );
}
