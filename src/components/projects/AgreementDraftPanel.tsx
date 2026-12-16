"use client";

import { useActionState } from "react";

import { agreementDraftAction } from "@/components/projects/agreementDraftActions";
import type { ProjectFormState } from "@/components/projects/ProjectTermsForm";

const IDLE: ProjectFormState = { kind: "idle" };

export const DRAFT_KIND_LABEL: Record<string, string> = {
  PROJECT: "Project agreement",
  LANDLORD_AGENT: "Landlord and Agent",
  LANDLORD_INVESTOR: "Landlord and investors",
  AGENT_INVESTOR: "Agent and investors",
  INVESTOR_CO_INVESTOR: "Lead Investor and Co-Investors",
};

export type DraftPanelItem = {
  id: string;
  kind: string;
  status: "DRAFT" | "APPROVED" | "DISCARDED";
  aiUsed: boolean;
  text: string;
  flags: { kind: string; message: string; source: string }[];
  problems: string[];
  used: boolean;
};

const FLAG_LABEL: Record<string, string> = {
  missing: "Missing",
  inconsistent: "Does not add up",
  check: "Check",
};

function Message({ state }: { state: ProjectFormState }) {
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

function DraftEditor({ draft, path }: { draft: DraftPanelItem; path: string }) {
  const [state, action, pending] = useActionState(agreementDraftAction, IDLE);
  const button = "rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60";
  return (
    <li
      className="rounded-lg border border-line bg-white p-4"
      data-testid="agreement-draft"
    >
      <p className="font-semibold text-primary">
        {DRAFT_KIND_LABEL[draft.kind] ?? draft.kind} · draft
      </p>
      <p className="text-xs text-muted" data-testid="draft-ai">
        {draft.aiUsed
          ? "AI filled this draft from the project's figures. It can be wrong: check every line."
          : "Filled from the project's figures. AI was not used."}
      </p>
      {draft.flags.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm" data-testid="draft-flags">
          {draft.flags.map((flag, index) => (
            <li key={index} className="text-body">
              <span className="font-semibold text-warning">
                {FLAG_LABEL[flag.kind] ?? "Check"}:
              </span>{" "}
              {flag.message}
              {flag.source === "ai" && <span className="text-muted"> (AI note)</span>}
            </li>
          ))}
        </ul>
      )}
      <form action={action} className="mt-3 space-y-3">
        <input type="hidden" name="draftId" value={draft.id} />
        <input type="hidden" name="path" value={path} />
        <label className="block text-sm font-medium text-primary">
          Agreement text
          <textarea
            name="text"
            defaultValue={draft.text}
            rows={18}
            maxLength={60000}
            className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 font-mono text-xs text-body"
          />
        </label>
        {draft.problems.length > 0 && (
          <div className="text-sm text-muted">
            <p className="font-medium text-primary">Before you can approve:</p>
            <ul className="list-disc pl-5">
              {draft.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-muted">
          Approving turns this text into the PDF that the parties sign. You are
          responsible for the wording.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            name="intent"
            value="save"
            disabled={pending}
            className={`${button} border border-line text-primary`}
          >
            Save
          </button>
          <button
            name="intent"
            value="approve"
            disabled={pending}
            className={`${button} bg-primary text-white`}
          >
            Save and approve
          </button>
          <button
            name="intent"
            value="discard"
            disabled={pending}
            className={`${button} text-danger`}
          >
            Discard
          </button>
          <Message state={state} />
        </div>
      </form>
    </li>
  );
}

/**
 * ADR-106 (Brief v3.0 §9): the Solicitor starts an agreement from a template,
 * sees what the figures lack, edits and approves. Nothing reaches the parties
 * from here: an approved draft is then prepared and sent as an agreement.
 */
export function AgreementDraftPanel({
  projectId,
  path,
  drafts,
}: {
  projectId: string;
  path: string;
  drafts: DraftPanelItem[];
}) {
  const [state, action, pending] = useActionState(agreementDraftAction, IDLE);
  const open = drafts.filter((draft) => draft.status === "DRAFT");
  const ready = drafts.filter((draft) => draft.status === "APPROVED" && !draft.used);
  return (
    <div className="max-w-3xl space-y-4" data-testid="agreement-drafts">
      <p className="text-sm text-muted">
        Start from a template. The templates are placeholders, not legal wording: replace
        them with your firm&apos;s. Figures come from the project&apos;s records, and
        anything missing or that does not add up is listed for you.
      </p>
      <form action={action} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="intent" value="start" />
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="path" value={path} />
        <label className="block text-sm font-medium text-primary">
          Kind of agreement
          <select
            name="kind"
            className="mt-1 block rounded-lg border border-line bg-white px-3 py-2 text-sm text-body"
          >
            {Object.entries(DRAFT_KIND_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={pending}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          {pending ? "Drafting…" : "Start a draft"}
        </button>
        <Message state={state} />
      </form>
      {open.length > 0 && (
        <ul className="space-y-4">
          {open.map((draft) => (
            <DraftEditor key={draft.id} draft={draft} path={path} />
          ))}
        </ul>
      )}
      {ready.length > 0 && (
        <p className="text-sm text-success" data-testid="drafts-ready">
          {ready.length === 1
            ? "One approved draft is"
            : `${ready.length} approved drafts are`}{" "}
          ready. Choose it under &quot;Prepare an agreement&quot; below.
        </p>
      )}
    </div>
  );
}
