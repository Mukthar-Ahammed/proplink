/**
 * The scoring engine behind every competition in Developer Brief v3.0 §7:
 * Agents, Lead Investors, Solicitors and Co-Investors. Pure and deterministic:
 * the same entries and weights always give the same ranking, so every result
 * can be explained, stored and re-checked on appeal. No database, no AI.
 *
 * Arithmetic is in integers (hundredths of a point) so ranking never depends
 * on floating-point rounding.
 */

export const COMPETITION_KINDS = [
  "AGENT",
  "LEAD_INVESTOR",
  "SOLICITOR",
  "CO_INVESTOR",
] as const;
export type CompetitionKind = (typeof COMPETITION_KINDS)[number];

/** How one factor turns a raw value into a 0-100 score. */
export type FactorRule =
  /** Share of the best (highest) value entered. */
  | { kind: "higher" }
  /** The best (lowest) value entered, divided by this one. */
  | { kind: "lower" }
  /** Closeness to the middle value entered; outliers either way lose marks. */
  | { kind: "nearMedian" }
  /** A fixed scale, the same in every competition (for example stars out of 5). */
  | { kind: "scale"; max: number };

export type FactorDef = {
  key: string;
  label: string;
  rule: FactorRule;
  /** Score (0-100) when the entry has no value for this factor. */
  missing: number;
  /** One plain sentence for the public "How scoring works" page. */
  explain: string;
};

const REVIEWS: FactorDef = {
  key: "reviews",
  label: "Reviews",
  rule: { kind: "scale", max: 5 },
  missing: 50,
  explain:
    "Your average star rating out of 5. A member with no reviews yet gets half marks, so newcomers can still win.",
};

export const COMPETITIONS: Record<
  CompetitionKind,
  { label: string; factors: FactorDef[] }
> = {
  AGENT: {
    label: "Agents",
    factors: [
      REVIEWS,
      {
        key: "fee",
        label: "Fee",
        rule: { kind: "lower" },
        missing: 0,
        explain: "The lowest fee offered gets full marks; a fee twice as high gets half.",
      },
      {
        key: "valuation",
        label: "Valuation",
        rule: { kind: "nearMedian" },
        missing: 0,
        explain:
          "Valuations close to the middle of all valuations offered score best. Unusually high or low valuations lose marks.",
      },
      {
        key: "timeline",
        label: "Timeline",
        rule: { kind: "lower" },
        missing: 0,
        explain: "The shortest timeline gets full marks; one twice as long gets half.",
      },
    ],
  },
  LEAD_INVESTOR: {
    label: "Lead Investors",
    factors: [
      {
        key: "return",
        label: "Return offered",
        rule: { kind: "higher" },
        missing: 0,
        explain:
          "The proposal offering the best return and profit split to the other parties gets full marks; others score in proportion.",
      },
      {
        key: "timeline",
        label: "Timeline",
        rule: { kind: "lower" },
        missing: 0,
        explain: "The shortest timeline gets full marks; one twice as long gets half.",
      },
      {
        key: "fundsAndRecord",
        label: "Funds and track record",
        rule: { kind: "scale", max: 100 },
        missing: 0,
        explain: "Checked proof of funds and completed projects on PropLink.",
      },
      REVIEWS,
    ],
  },
  SOLICITOR: {
    label: "Solicitors",
    factors: [
      {
        key: "fee",
        label: "Fixed fee",
        rule: { kind: "lower" },
        missing: 0,
        explain: "The lowest fixed fee gets full marks; a fee twice as high gets half.",
      },
      REVIEWS,
    ],
  },
  CO_INVESTOR: {
    label: "Co-Investors",
    factors: [
      {
        key: "amount",
        label: "Amount offered",
        rule: { kind: "higher" },
        missing: 0,
        explain:
          "The largest amount offered gets full marks; others score in proportion.",
      },
      {
        key: "share",
        label: "Profit share asked",
        rule: { kind: "lower" },
        missing: 0,
        explain:
          "The lowest profit share asked gets full marks; a share twice as high gets half.",
      },
      REVIEWS,
      {
        key: "proofOfFunds",
        label: "Proof of funds",
        rule: { kind: "scale", max: 100 },
        missing: 0,
        explain: "Full marks once proof of funds has been checked.",
      },
    ],
  },
};

export type Weights = Record<string, number>;

export type ScoreEntry = {
  /** Unique within the competition (for example the proposal id). */
  id: string;
  /** Profile id of the member who owns the entry; used for appeals. */
  ownerId?: string;
  /** Raw value per factor key. Missing or null uses the factor's `missing` score. */
  values: Record<string, number | null | undefined>;
  /** Brief §7: a member with an upheld complaint ranks behind every clean one. */
  penalised?: boolean;
  /** Breaks an exact tie; lower wins (for example the time last appointed). */
  tieBreak?: number;
};

export type FactorScore = {
  key: string;
  label: string;
  weight: number;
  value: number | null;
  /** 0-100, two decimal places. */
  score: number;
  /** Points this factor adds to the total: weight × score ÷ 100. */
  points: number;
};

export type ScoreResult = {
  id: string;
  ownerId: string | null;
  rank: number;
  /** 0-100, two decimal places. */
  total: number;
  penalised: boolean;
  /** Same total and penalty state as another entry; order came from the tie-break. */
  tied: boolean;
  breakdown: FactorScore[];
};

export type ScoreOutcome = {
  kind: CompetitionKind;
  weights: Weights;
  results: ScoreResult[];
  winnerId: string | null;
};

const FULL = 10_000; // 100.00 in hundredths

/** Null when the weights are usable, otherwise what is wrong with them. */
export function weightsProblem(kind: CompetitionKind, weights: Weights): string | null {
  const keys = COMPETITIONS[kind].factors.map((factor) => factor.key);
  const given = Object.keys(weights);
  if (given.length !== keys.length || keys.some((key) => !(key in weights))) {
    return `Weights must cover exactly: ${keys.join(", ")}`;
  }
  let sum = 0;
  for (const key of keys) {
    const weight = weights[key];
    if (!Number.isInteger(weight) || weight < 0 || weight > 100) {
      return "Each weight is a whole number from 0 to 100";
    }
    sum += weight;
  }
  return sum === 100 ? null : `Weights must add up to 100 (they add up to ${sum})`;
}

function median(sorted: number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

const clamp = (ratio: number) => Math.round(FULL * Math.min(1, Math.max(0, ratio)));

/** One factor's score, in hundredths, for every entry (same order as given). */
function factorScores(factor: FactorDef, values: (number | null)[]): number[] {
  const present = values.filter((value): value is number => value !== null);
  const missing = Math.round(factor.missing * 100);
  if (present.length === 0) return values.map(() => missing);
  const rule = factor.rule;
  let score: (value: number) => number;
  if (rule.kind === "scale") {
    score = (value) => clamp(value / rule.max);
  } else if (rule.kind === "higher") {
    const best = Math.max(...present);
    score = (value) => (value === best ? FULL : clamp(value / best));
  } else if (rule.kind === "lower") {
    const best = Math.min(...present);
    score = (value) => (value === best ? FULL : best <= 0 ? 0 : clamp(best / value));
  } else {
    const middle = median([...present].sort((a, b) => a - b));
    score = (value) =>
      value === middle
        ? FULL
        : middle <= 0
          ? 0
          : clamp(1 - Math.abs(value - middle) / middle);
  }
  return values.map((value) => (value === null ? missing : score(value)));
}

/**
 * Scores and ranks a competition. Throws on a programming or settings error
 * (bad weights, duplicate ids, a negative or non-finite value) rather than
 * ranking on bad data.
 */
export function scoreCompetition(
  kind: CompetitionKind,
  weights: Weights,
  entries: ScoreEntry[],
): ScoreOutcome {
  const problem = weightsProblem(kind, weights);
  if (problem) throw new Error(problem);
  const factors = COMPETITIONS[kind].factors;
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) {
    throw new Error("Entry ids must be unique");
  }

  const raw = (entry: ScoreEntry, key: string): number | null => {
    const value = entry.values[key];
    if (value === null || value === undefined) return null;
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`Entry ${entry.id} has an invalid ${key}`);
    }
    return value;
  };

  const perFactor = factors.map((factor) => {
    const values = entries.map((entry) => raw(entry, factor.key));
    return { factor, values, scores: factorScores(factor, values) };
  });

  const scored = entries.map((entry, index) => {
    let total = 0; // weight × hundredths; 1,000,000 = 100 points
    const breakdown: FactorScore[] = perFactor.map(({ factor, values, scores }) => {
      const weight = weights[factor.key];
      const weighted = weight * scores[index];
      total += weighted;
      return {
        key: factor.key,
        label: factor.label,
        weight,
        value: values[index],
        score: scores[index] / 100,
        points: Math.round(weighted / 100) / 100,
      };
    });
    return { entry, total, breakdown };
  });

  scored.sort((a, b) => {
    const penalty =
      Number(a.entry.penalised === true) - Number(b.entry.penalised === true);
    if (penalty !== 0) return penalty;
    if (a.total !== b.total) return b.total - a.total;
    const tieA = a.entry.tieBreak ?? Number.POSITIVE_INFINITY;
    const tieB = b.entry.tieBreak ?? Number.POSITIVE_INFINITY;
    if (tieA !== tieB) return tieA < tieB ? -1 : 1;
    return a.entry.id < b.entry.id ? -1 : 1;
  });

  const same = (a: (typeof scored)[number] | undefined, b: (typeof scored)[number]) =>
    a !== undefined &&
    a.total === b.total &&
    (a.entry.penalised === true) === (b.entry.penalised === true);

  const results: ScoreResult[] = scored.map((item, index) => ({
    id: item.entry.id,
    ownerId: item.entry.ownerId ?? null,
    rank: index + 1,
    total: Math.round(item.total / 100) / 100,
    penalised: item.entry.penalised === true,
    tied: same(scored[index - 1], item) || same(scored[index + 1], item),
    breakdown: item.breakdown,
  }));

  return { kind, weights: { ...weights }, results, winnerId: results[0]?.id ?? null };
}
