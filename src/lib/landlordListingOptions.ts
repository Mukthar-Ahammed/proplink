/**
 * Choices on the short Landlord listing form (ADR-083). Client-safe: shared
 * by the form, the server-side validation and the text template.
 */

export const CONDITION_TAGS = [
  {
    value: "FULL_REFURBISHMENT",
    label: "Needs a full refurbishment",
    work: "A full refurbishment is needed.",
  },
  {
    value: "ROOF",
    label: "Roof problems",
    defect: "The roof needs repair.",
    work: "Roof repairs.",
  },
  {
    value: "DAMP",
    label: "Damp or mould",
    defect: "There is damp or mould.",
    work: "Damp treatment.",
  },
  {
    value: "STRUCTURAL",
    label: "Cracks or subsidence",
    defect: "There are signs of structural movement, such as cracks or subsidence.",
    work: "A structural survey and any repairs it recommends.",
  },
  {
    value: "FIRE_OR_FLOOD",
    label: "Fire or flood damage",
    defect: "The property has fire or flood damage.",
    work: "Repairs after fire or flood damage.",
  },
  {
    value: "ELECTRICS_PLUMBING",
    label: "Old electrics or plumbing",
    defect: "The electrics or plumbing are old or unsafe.",
    work: "Rewiring or replumbing.",
  },
  {
    value: "KITCHEN_BATHROOM",
    label: "Kitchen or bathroom needs replacing",
    work: "A new kitchen or bathroom.",
  },
  {
    value: "LONG_TERM_EMPTY",
    label: "Empty for a long time",
    defect: "The property has been empty for a long time.",
  },
  {
    value: "PLANNING_POTENTIAL",
    label: "Room to extend or develop",
    work: "There may be potential to extend or develop, subject to planning.",
  },
] as const satisfies readonly {
  value: string;
  label: string;
  defect?: string;
  work?: string;
}[];

export type ConditionTagValue = (typeof CONDITION_TAGS)[number]["value"];

export const CONDITION_TAG_VALUES = CONDITION_TAGS.map((tag) => tag.value) as [
  ConditionTagValue,
  ...ConditionTagValue[],
];

export function conditionTagLabel(value: string): string {
  return CONDITION_TAGS.find((tag) => tag.value === value)?.label ?? value;
}

/** Suggested types; the stored value is free text (max 60), so older listings still fit. */
export const PROPERTY_TYPES = [
  "Terraced house",
  "Semi-detached house",
  "Detached house",
  "Bungalow",
  "Flat",
  "Maisonette",
  "Commercial building",
  "Mixed use",
  "Other",
] as const;

export const LAND_TYPES = [
  "Building plot",
  "Brownfield site",
  "Garden land",
  "Agricultural land",
  "Other land",
] as const;

export const CONDITION_NOTE_MAX = 300;
