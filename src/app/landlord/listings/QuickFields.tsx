"use client";

import { useState, useTransition } from "react";

import {
  CONDITION_NOTE_MAX,
  CONDITION_TAGS,
  LAND_TYPES,
  PROPERTY_TYPES,
} from "@/lib/landlordListingOptions";

import { lookupPostcodeAction } from "./actions";
import { CHOICE, INPUT, LABEL, SECONDARY_SM } from "./ui";

/** Matches the server's check; the server is still the authority. */
const UK_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;

/**
 * Postcode, street and town (ADR-083). Typing a full postcode fills the town
 * from the area lookup; the street is always typed by the Landlord. What is
 * shown here is a convenience: the server looks the postcode up again on save.
 */
export function AddressFields({
  initial,
}: {
  initial: { postcode: string; addressLine1: string; city: string };
}) {
  const [postcode, setPostcode] = useState(initial.postcode);
  const [city, setCity] = useState(initial.city);
  const [cityTouched, setCityTouched] = useState(initial.city !== "");
  const [area, setArea] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastLooked, setLastLooked] = useState(initial.postcode.toUpperCase());
  const [pending, startTransition] = useTransition();

  function lookUp(value: string) {
    const candidate = value.trim().toUpperCase();
    if (!UK_POSTCODE.test(candidate) || candidate === lastLooked) return;
    setLastLooked(candidate);
    startTransition(async () => {
      const result = await lookupPostcodeAction(candidate);
      if (result.status === "found") {
        setError(null);
        setPostcode(result.postcode);
        setArea([result.town, result.region].filter(Boolean).join(", ") || null);
        if (!cityTouched && result.town) setCity(result.town);
      } else {
        setArea(null);
        setError(result.message);
      }
    });
  }

  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="space-y-1">
        <label htmlFor="postcode" className={LABEL}>
          Postcode
        </label>
        <div className="flex gap-2">
          <input
            id="postcode"
            name="postcode"
            required
            maxLength={10}
            autoComplete="postal-code"
            value={postcode}
            onChange={(event) => {
              setPostcode(event.target.value);
              if (UK_POSTCODE.test(event.target.value.trim())) lookUp(event.target.value);
            }}
            onBlur={(event) => lookUp(event.target.value)}
            placeholder="e.g. LS1 1AA"
            className={`${INPUT} uppercase`}
            aria-describedby="postcode-status"
          />
          <button
            type="button"
            className={SECONDARY_SM}
            disabled={pending}
            onClick={() => {
              setLastLooked("");
              lookUp(postcode);
            }}
          >
            {pending ? "…" : "Find"}
          </button>
        </div>
        <p id="postcode-status" aria-live="polite" className="text-xs">
          {error ? (
            <span className="text-danger">{error}</span>
          ) : area ? (
            <span className="text-success">Found: {area}</span>
          ) : (
            <span className="text-muted">We&apos;ll fill in the area for you.</span>
          )}
        </p>
      </div>
      <div className="space-y-1 sm:col-span-2">
        <label htmlFor="addressLine1" className={LABEL}>
          House number and street
        </label>
        <input
          id="addressLine1"
          name="addressLine1"
          required
          maxLength={200}
          autoComplete="address-line1"
          defaultValue={initial.addressLine1}
          placeholder="e.g. 12 Mill Lane"
          className={INPUT}
        />
        <p className="text-xs text-muted">
          Kept private. An agent only sees it once you accept their visit.
        </p>
      </div>
      <div className="space-y-1 sm:col-span-3">
        <label htmlFor="city" className={LABEL}>
          Town or city
        </label>
        <input
          id="city"
          name="city"
          maxLength={100}
          autoComplete="address-level2"
          value={city}
          onChange={(event) => {
            setCity(event.target.value);
            setCityTouched(true);
          }}
          className={INPUT}
        />
      </div>
    </div>
  );
}

/** Property or land, then a type list that matches the choice. */
export function KindAndTypeFields({
  initial,
}: {
  initial: { propertyKind: string; propertyType: string; landAreaSqm?: string };
}) {
  const [kind, setKind] = useState(initial.propertyKind || "PROPERTY");
  const options: readonly string[] = kind === "LAND" ? LAND_TYPES : PROPERTY_TYPES;
  // Keep an older free-text type selectable so editing never loses it.
  const types =
    initial.propertyType && !options.includes(initial.propertyType)
      ? [initial.propertyType, ...options]
      : options;
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className={`${LABEL} mb-2`}>What are you listing?</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ["PROPERTY", "A property", "House, flat, commercial building"],
            ["LAND", "Development land", "Plots, brownfield sites, garden land"],
          ].map(([value, label, hint]) => (
            <label key={value} className={CHOICE}>
              <input
                className="accent-accent"
                type="radio"
                name="propertyKind"
                value={value}
                checked={kind === value}
                onChange={() => setKind(value)}
              />
              <span>
                <span className="block font-semibold text-primary">{label}</span>
                <span className="text-xs text-muted">{hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="propertyType" className={LABEL}>
            Type
          </label>
          <select
            id="propertyType"
            name="propertyType"
            defaultValue={initial.propertyType}
            key={kind}
            className={INPUT}
          >
            <option value="">Choose…</option>
            {types.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>
        {kind === "LAND" && (
          <div className="space-y-1">
            <label htmlFor="landAreaSqm" className={LABEL}>
              Land area in square metres (optional)
            </label>
            <input
              id="landAreaSqm"
              name="landAreaSqm"
              inputMode="numeric"
              maxLength={9}
              defaultValue={initial.landAreaSqm ?? ""}
              className={INPUT}
            />
            <p className="text-xs text-muted">The agent can measure it on their visit.</p>
          </div>
        )}
      </div>
    </div>
  );
}

/** Quick condition answers; the agent does the detailed survey later. */
export function ConditionFields({
  initial,
}: {
  initial: { conditionTags: string[]; conditionNote: string };
}) {
  return (
    <fieldset className="space-y-3">
      <legend className={`${LABEL} mb-1`}>What needs doing? Tick any that apply</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {CONDITION_TAGS.map((tag) => (
          <label key={tag.value} className={`${CHOICE} py-2.5`}>
            <input
              className="accent-accent"
              type="checkbox"
              name="conditionTags"
              value={tag.value}
              defaultChecked={initial.conditionTags.includes(tag.value)}
            />
            {tag.label}
          </label>
        ))}
      </div>
      <div className="space-y-1">
        <label htmlFor="conditionNote" className={LABEL}>
          Anything else? (optional)
        </label>
        <input
          id="conditionNote"
          name="conditionNote"
          maxLength={CONDITION_NOTE_MAX}
          defaultValue={initial.conditionNote}
          placeholder="One line is enough, e.g. 'boiler not working since 2023'"
          className={INPUT}
        />
      </div>
    </fieldset>
  );
}

/** Refurbishment or development joint venture (TRD LL-1). */
export function OutcomeField({ initial }: { initial: string }) {
  return (
    <fieldset>
      <legend className={`${LABEL} mb-2`}>What would you like to happen?</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {[
          ["REFURBISHMENT", "Refurbishment"],
          ["DEVELOPMENT_JV", "Development joint venture"],
        ].map(([value, label]) => (
          <label key={value} className={CHOICE}>
            <input
              className="accent-accent"
              type="radio"
              name="desiredOutcome"
              value={value}
              required
              defaultChecked={initial === value}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
