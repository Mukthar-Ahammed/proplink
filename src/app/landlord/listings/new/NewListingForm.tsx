"use client";

import { useActionState } from "react";

import { createListingAction, type FormState } from "../actions";
import {
  AddressFields,
  ConditionFields,
  KindAndTypeFields,
  OutcomeField,
} from "../QuickFields";
import { BUTTON } from "../ui";

/**
 * The short Landlord form (ADR-083): about a minute to fill in. The server
 * looks up the postcode and writes the title and description; the Landlord
 * checks them on the next page before submitting.
 */
export function NewListingForm() {
  const [state, formAction, pending] = useActionState(createListingAction, {
    kind: "idle",
  } as FormState);
  return (
    <form action={formAction} className="space-y-7">
      <AddressFields initial={{ postcode: "", addressLine1: "", city: "" }} />
      <KindAndTypeFields initial={{ propertyKind: "PROPERTY", propertyType: "" }} />
      <ConditionFields initial={{ conditionTags: [], conditionNote: "" }} />
      <OutcomeField initial="" />
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" disabled={pending} className={BUTTON}>
          {pending ? "Writing your listing…" : "Create my listing"}
        </button>
        {pending && (
          <p role="status" className="text-sm text-muted">
            This can take a few seconds.
          </p>
        )}
        {state.kind === "error" && (
          <p role="alert" className="text-sm text-danger">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
