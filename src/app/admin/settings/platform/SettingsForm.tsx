"use client";

import { useActionState } from "react";

import { COMPETITION_KINDS, COMPETITIONS } from "@/services/scoring/engine";
import type { PlatformSettings } from "@/services/scoring/settingsSchema";

import { savePlatformSettingsAction, type SettingsState } from "./actions";

const INPUT =
  "w-28 rounded-2xl border border-line bg-white px-3 py-2 text-sm text-body focus:border-accent focus:outline-none";
const LEGEND = "text-base font-semibold text-primary";
const HINT = "text-sm text-muted";

function NumberField({
  name,
  label,
  value,
  min,
  max,
}: {
  name: string;
  label: string;
  value: number;
  min: number;
  max: number;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={name} className="block text-sm font-medium text-primary">
        {label}
      </label>
      <input
        id={name}
        name={name}
        type="number"
        min={min}
        max={max}
        required
        defaultValue={value}
        className={INPUT}
      />
    </div>
  );
}

const ROLES = [
  ["AGENT", "Agent"],
  ["LEAD_INVESTOR", "Lead Investor"],
  ["CO_INVESTOR", "Co-Investor"],
  ["SOLICITOR", "Solicitor"],
] as const;

export function SettingsForm({ settings }: { settings: PlatformSettings }) {
  const [state, formAction, pending] = useActionState(savePlatformSettingsAction, {
    kind: "idle",
  } as SettingsState);
  return (
    <form action={formAction} className="space-y-8">
      {COMPETITION_KINDS.map((kind) => (
        <fieldset key={kind} className="space-y-3">
          <legend className={LEGEND}>{COMPETITIONS[kind].label}: scoring weights</legend>
          <p className={HINT}>Whole numbers that add up to 100.</p>
          <div className="flex flex-wrap gap-4">
            {COMPETITIONS[kind].factors.map((factor) => (
              <NumberField
                key={factor.key}
                name={`weights.${kind}.${factor.key}`}
                label={factor.label}
                value={settings.weights[kind][factor.key]}
                min={0}
                max={100}
              />
            ))}
          </div>
        </fieldset>
      ))}

      <fieldset className="space-y-3">
        <legend className={LEGEND}>Competition windows (hours)</legend>
        <div className="flex flex-wrap gap-4">
          <NumberField
            name="windows.agentHours"
            label="Agents"
            value={settings.windows.agentHours}
            min={24}
            max={168}
          />
          <NumberField
            name="windows.leadHours"
            label="Lead Investors"
            value={settings.windows.leadHours}
            min={24}
            max={336}
          />
          <NumberField
            name="windows.solicitorHours"
            label="Solicitors"
            value={settings.windows.solicitorHours}
            min={24}
            max={168}
          />
          <NumberField
            name="windows.coInvestorHours"
            label="Co-Investors"
            value={settings.windows.coInvestorHours}
            min={24}
            max={336}
          />
          <NumberField
            name="windows.winnerConfirmHours"
            label="Winner must confirm within"
            value={settings.windows.winnerConfirmHours}
            min={1}
            max={168}
          />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className={LEGEND}>Valuation and fees</legend>
        <p className={HINT}>In hundredths of a percent: 1000 means 10%, 100 means 1%.</p>
        <div className="flex flex-wrap gap-4">
          <NumberField
            name="valuationGapBasisPoints"
            label="Valuation-gap alert above"
            value={settings.valuationGapBasisPoints}
            min={100}
            max={5000}
          />
          <NumberField
            name="agentMinFeeBasisPoints"
            label="Minimum agent fee (0 = none)"
            value={settings.agentMinFeeBasisPoints}
            min={0}
            max={500}
          />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className={LEGEND}>Booked calls per member per month</legend>
        <div className="flex flex-wrap gap-4">
          {ROLES.map(([role, label]) => (
            <NumberField
              key={role}
              name={`callsPerMonth.${role}`}
              label={label}
              value={settings.callsPerMonth[role]}
              min={0}
              max={100}
            />
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className={LEGEND}>Badges</legend>
        <div className="flex flex-wrap gap-4">
          <div className="space-y-1">
            <label
              htmlFor="badges.milestones"
              className="block text-sm font-medium text-primary"
            >
              Completed-project milestones
            </label>
            <input
              id="badges.milestones"
              name="badges.milestones"
              type="text"
              required
              defaultValue={settings.badges.milestones.join(", ")}
              aria-describedby="milestones-hint"
              className={`${INPUT} w-48`}
            />
            <p id="milestones-hint" className={HINT}>
              Numbers separated by commas, going up.
            </p>
          </div>
          <NumberField
            name="badges.topRatedMinTenths"
            label="Top Rated: minimum average (45 = 4.5 stars)"
            value={settings.badges.topRatedMinTenths}
            min={10}
            max={50}
          />
          <NumberField
            name="badges.topRatedMinReviews"
            label="Top Rated: minimum reviews"
            value={settings.badges.topRatedMinReviews}
            min={1}
            max={100}
          />
          <NumberField
            name="badges.fastFinisherMinProjects"
            label="Fast Finisher: projects sold within plan"
            value={settings.badges.fastFinisherMinProjects}
            min={1}
            max={50}
          />
          <NumberField
            name="badges.monthlyTopPlaces"
            label="Monthly Top: leaderboard places"
            value={settings.badges.monthlyTopPlaces}
            min={1}
            max={50}
          />
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className={LEGEND}>Complaints and subscriber perks</legend>
        <div className="flex flex-wrap items-end gap-4">
          <NumberField
            name="complaints.penaltyDays"
            label="Upheld complaint counts for (days)"
            value={settings.complaints.penaltyDays}
            min={30}
            max={1825}
          />
          <NumberField
            name="perks.earlyNoticeHours"
            label="Subscribers hear of new rounds early (hours, 0 = off)"
            value={settings.perks.earlyNoticeHours}
            min={0}
            max={72}
          />
          <label className="flex items-center gap-2 text-sm font-medium text-primary">
            <input
              type="checkbox"
              name="perks.featuredProfiles"
              defaultChecked={settings.perks.featuredProfiles}
            />
            Show “Featured” on subscribers’ profiles
          </label>
        </div>
      </fieldset>

      <div className="space-y-1">
        <label htmlFor="note" className="block text-sm font-medium text-primary">
          Why are you changing this? (optional, kept in the history)
        </label>
        <input
          id="note"
          name="note"
          type="text"
          maxLength={500}
          className={`${INPUT} w-full max-w-xl`}
        />
      </div>

      <button
        type="submit"
        disabled={pending}
        className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Saving…" : "Save as a new version"}
      </button>
      {state.kind === "saved" && (
        <p role="status" className="text-sm text-success">
          Saved as version {state.version}. Competitions already open keep their earlier
          settings.
        </p>
      )}
      {state.kind === "error" && (
        <p role="alert" className="text-sm text-danger">
          {state.message}
        </p>
      )}
    </form>
  );
}
