import { z } from "zod";

import {
  COMPETITION_KINDS,
  COMPETITIONS,
  weightsProblem,
  type CompetitionKind,
} from "./engine";

/**
 * Platform settings an Admin may change (Developer Brief v3.0 §7, §9, §10,
 * §12): scoring weights, competition windows, the valuation-gap threshold,
 * call limits and badge thresholds. Pure: shared by the service, the Admin
 * form and the public "How scoring works" page.
 */

const weight = z.coerce.number().int().min(0).max(100);

const weightsFor = (kind: CompetitionKind) =>
  z
    .object(
      Object.fromEntries(
        COMPETITIONS[kind].factors.map((factor) => [factor.key, weight]),
      ),
    )
    .strict()
    .superRefine((value, context) => {
      const problem = weightsProblem(kind, value);
      if (problem) {
        context.addIssue({
          code: "custom",
          message: `${COMPETITIONS[kind].label}: ${problem}`,
        });
      }
    });

const hours = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const calls = z.coerce.number().int().min(0).max(100);

export const platformSettingsSchema = z
  .object({
    weights: z
      .object({
        AGENT: weightsFor("AGENT"),
        LEAD_INVESTOR: weightsFor("LEAD_INVESTOR"),
        SOLICITOR: weightsFor("SOLICITOR"),
        CO_INVESTOR: weightsFor("CO_INVESTOR"),
      })
      .strict(),
    windows: z
      .object({
        /** Brief §4 step 2: 24-48 hours. */
        agentHours: hours(24, 168),
        leadHours: hours(24, 336),
        solicitorHours: hours(24, 168),
        coInvestorHours: hours(24, 336),
        /** Brief §4 step 7: the winner has 24 hours to confirm. */
        winnerConfirmHours: hours(1, 168),
      })
      .strict(),
    /** Brief §4 step 4: 1000 = 10%. */
    valuationGapBasisPoints: z.coerce.number().int().min(100).max(5000),
    /** Brief §7 minimum fee floor; 0 = none. 100 = 1%. */
    agentMinFeeBasisPoints: z.coerce.number().int().min(0).max(500),
    /** Brief §9: booked calls per member per month, by paying role. */
    callsPerMonth: z
      .object({
        AGENT: calls,
        LEAD_INVESTOR: calls,
        CO_INVESTOR: calls,
        SOLICITOR: calls,
      })
      .strict(),
    badges: z
      .object({
        /** Completed-project milestones, ascending. */
        milestones: z
          .array(z.coerce.number().int().min(1).max(1000))
          .min(1)
          .max(8)
          .refine(
            (list) =>
              list.every((value, index) => index === 0 || value > list[index - 1]),
            {
              message: "Milestones must go up, with no repeats",
            },
          ),
        /** Top Rated: minimum average in tenths of a star (45 = 4.5). */
        topRatedMinTenths: z.coerce.number().int().min(10).max(50),
        topRatedMinReviews: z.coerce.number().int().min(1).max(100),
        /** Fast Finisher: projects sold within the Lead's planned timeline. */
        fastFinisherMinProjects: z.coerce.number().int().min(1).max(50).default(1),
        /** Monthly leaderboard places that earn the Monthly Top 10 badge. */
        monthlyTopPlaces: z.coerce.number().int().min(1).max(50).default(10),
      })
      .strict(),
    /** Brief §7: how long an upheld complaint counts against a member. */
    complaints: z
      .object({ penaltyDays: z.coerce.number().int().min(30).max(1825) })
      .strict()
      .default({ penaltyDays: 365 }),
    /** Brief §7, §10 (Proposed): subscriber perks; both off by default. */
    perks: z
      .object({
        /** Hours subscribers hear about new rounds before everyone else; 0 = off. */
        earlyNoticeHours: z.coerce.number().int().min(0).max(72),
        /** Show "Featured" on subscribers' public profiles. */
        featuredProfiles: z.coerce.boolean(),
      })
      .strict()
      .default({ earlyNoticeHours: 0, featuredProfiles: false }),
  })
  .strict();

export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

/**
 * Defaults. Agent and Lead Investor weights, the 48-hour agent window, the
 * 24-hour confirmation and the 10% gap are the brief's suggestions. Solicitor
 * and Co-Investor weights, the other windows, the call limits and the Top
 * Rated thresholds are placeholders: the brief leaves them "to be set" (§7,
 * §15).
 */
export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  weights: {
    AGENT: { reviews: 30, fee: 30, valuation: 25, timeline: 15 },
    LEAD_INVESTOR: { return: 35, timeline: 25, fundsAndRecord: 25, reviews: 15 },
    SOLICITOR: { fee: 60, reviews: 40 },
    CO_INVESTOR: { amount: 40, share: 30, reviews: 20, proofOfFunds: 10 },
  },
  windows: {
    agentHours: 48,
    leadHours: 72,
    solicitorHours: 48,
    coInvestorHours: 72,
    winnerConfirmHours: 24,
  },
  valuationGapBasisPoints: 1000,
  agentMinFeeBasisPoints: 0,
  callsPerMonth: { AGENT: 4, LEAD_INVESTOR: 4, CO_INVESTOR: 4, SOLICITOR: 4 },
  badges: {
    milestones: [1, 5, 10, 25],
    topRatedMinTenths: 45,
    topRatedMinReviews: 5,
    fastFinisherMinProjects: 1,
    monthlyTopPlaces: 10,
  },
  complaints: { penaltyDays: 365 },
  perks: { earlyNoticeHours: 0, featuredProfiles: false },
};

/** Stored JSON → settings; anything unreadable falls back to the defaults. */
export function readPlatformSettings(stored: unknown): PlatformSettings {
  const parsed = platformSettingsSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_PLATFORM_SETTINGS;
}

export { COMPETITION_KINDS };
