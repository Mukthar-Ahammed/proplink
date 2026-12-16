"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { submitCoInvestorOfferAction } from "@/app/investor/projects/coInvestorActions";
import { Spinner } from "@/components/ui/spinner";

const field =
  "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-body";

/**
 * A Co-Investor's sealed offer (Brief v3.0 §4 step 9, ADR-103): the amount
 * and the share of the profit asked. Proof of funds is optional and scored;
 * it goes through the scanned upload route first.
 */
export function CoInvestorOfferForm({
  projectId,
  initial,
}: {
  projectId: string;
  initial: { amount: string; sharePercent: string; hasProof: boolean } | null;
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
      let proofFileId = "";
      if (file instanceof File && file.size > 0) {
        setStatus({ ok: true, message: "Uploading and scanning your proof of funds…" });
        const uploaded = await upload(file);
        if (!uploaded) return;
        proofFileId = uploaded;
      }
      const result = await submitCoInvestorOfferAction(projectId, {
        amount: String(form.get("amount") ?? ""),
        sharePercent: String(form.get("sharePercent") ?? ""),
        proofFileId,
      });
      setStatus(
        result.ok
          ? { ok: true, message: initial ? "Offer updated." : "Offer sent." }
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
    <form onSubmit={onSubmit} className="space-y-4" data-testid="co-investor-offer-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium text-primary">
          Amount (£)
          <input
            name="amount"
            required
            inputMode="decimal"
            pattern="\d{1,9}(\.\d{1,2})?"
            defaultValue={initial?.amount}
            className={field}
          />
        </label>
        <label className="block text-sm font-medium text-primary">
          Share of the profit you ask (%)
          <input
            name="sharePercent"
            type="number"
            required
            min={0.01}
            max={100}
            step="0.01"
            defaultValue={initial?.sharePercent}
            className={field}
          />
        </label>
      </div>
      <label className="block text-sm font-medium text-primary">
        Proof of funds (optional
        {initial?.hasProof ? "; upload only to replace the one you sent" : ""})
        <input
          name="proof"
          type="file"
          accept="application/pdf,image/jpeg,image/png"
          className="mt-1 block w-full text-sm text-body"
        />
        <span className="mt-1 block text-xs font-normal text-muted">
          Checked proof scores better. PropLink checks it; other investors never see it.
          {initial?.hasProof ? " Without a new file, the proof you sent stays." : ""}
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-strong disabled:opacity-60"
        >
          {busy && <Spinner />}
          {initial ? "Update offer" : "Send sealed offer"}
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
