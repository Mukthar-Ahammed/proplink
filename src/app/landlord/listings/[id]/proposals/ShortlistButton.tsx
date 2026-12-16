"use client";

import { useActionState } from "react";

import { shortlistAgentAction, type FormState } from "../../actions";
import { SECONDARY_SM } from "../../ui";

const IDLE: FormState = { kind: "idle" };

/** Shortlist one agent for a free valuation visit (Brief v3.0 §4 step 2; ADR-092). */
export function ShortlistButton({
  listingId,
  proposalId,
  agentName,
}: {
  listingId: string;
  proposalId: string;
  agentName: string;
}) {
  const [state, action, pending] = useActionState(shortlistAgentAction, IDLE);
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="listingId" value={listingId} />
      <input type="hidden" name="proposalId" value={proposalId} />
      <button type="submit" disabled={pending} className={SECONDARY_SM}>
        {pending ? "Shortlisting…" : "Shortlist"}
        <span className="sr-only"> {agentName}</span>
      </button>
      {state.kind === "error" && (
        <p role="alert" className="text-sm text-danger">
          {state.message}
        </p>
      )}
    </form>
  );
}
