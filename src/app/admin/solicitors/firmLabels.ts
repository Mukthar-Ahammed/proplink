/** Badge tone and label for each Solicitor firm status (ADR-086). */
export const FIRM_TONE = {
  PENDING: "warning",
  APPROVED: "success",
  SUSPENDED: "danger",
  REMOVED: "default",
} as const;

export const FIRM_LABEL = {
  PENDING: "Needs checking",
  APPROVED: "Approved",
  SUSPENDED: "Suspended",
  REMOVED: "Removed",
} as const;

export const day = (value: Date | null) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(value)
    : null;
