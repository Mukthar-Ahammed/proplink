"use client";

import { useActionState } from "react";

import {
  agreePriceAction,
  ricsOfferAction,
  setAskingPriceAction,
  type PriceFormState,
} from "../priceActions";
import { BUTTON, BUTTON_SM, INPUT, LABEL, SECONDARY_SM } from "../ui";

const IDLE: PriceFormState = { kind: "idle" };

function Feedback({ state }: { state: PriceFormState }) {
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

/** The Landlord's asking price (ADR-093). Agents competing for the listing never see it. */
export function AskingPriceForm({
  listingId,
  defaultValue,
}: {
  listingId: string;
  defaultValue: string;
}) {
  const [state, action, pending] = useActionState(setAskingPriceAction, IDLE);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="listingId" value={listingId} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="askingPrice" className={LABEL}>
            Your asking price (£)
          </label>
          <input
            id="askingPrice"
            name="askingPrice"
            inputMode="decimal"
            maxLength={16}
            defaultValue={defaultValue}
            placeholder="e.g. 200000"
            className={`${INPUT} w-48`}
          />
        </div>
        <button type="submit" disabled={pending} className={BUTTON_SM}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

/** Agree the mandated Agent's proposed price (ADR-093). */
export function AgreePriceForm({
  listingId,
  reportVersion,
  priceGBP,
  priceLabel,
}: {
  listingId: string;
  reportVersion: number;
  priceGBP: string;
  priceLabel: string;
}) {
  const [state, action, pending] = useActionState(agreePriceAction, IDLE);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="listingId" value={listingId} />
      <input type="hidden" name="reportVersion" value={reportVersion} />
      <input type="hidden" name="priceGBP" value={priceGBP} />
      <button type="submit" disabled={pending} className={BUTTON}>
        {pending ? "Agreeing…" : `Agree ${priceLabel}`}
      </button>
      <Feedback state={state} />
    </form>
  );
}

/** Yes or no to an independent RICS valuation (recorded only; ADR-093). */
export function RicsOfferForm({
  listingId,
  alertId,
}: {
  listingId: string;
  alertId: string;
}) {
  const [state, action, pending] = useActionState(ricsOfferAction, IDLE);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="listingId" value={listingId} />
      <input type="hidden" name="alertId" value={alertId} />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          name="wanted"
          value="yes"
          disabled={pending}
          className={BUTTON_SM}
        >
          Yes, I&apos;d like one
        </button>
        <button
          type="submit"
          name="wanted"
          value="no"
          disabled={pending}
          className={SECONDARY_SM}
        >
          No thanks
        </button>
      </div>
      <Feedback state={state} />
    </form>
  );
}
