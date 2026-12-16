/**
 * UK wall-clock time ⇄ UTC instants (ADR-084). Visit times are typed and shown
 * in Europe/London and stored as UTC, so BST/GMT changes are handled. Uses
 * only `Intl`; no timezone library.
 */

const ZONE = "Europe/London";
const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

const partsFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function londonParts(date: Date) {
  const parts = Object.fromEntries(
    partsFormatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** "2026-12-01T10:30" as seen on a `datetime-local` input, in UK time. */
export function toLondonLocalInput(date: Date): string {
  const p = londonParts(date);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * UK wall-clock "YYYY-MM-DDTHH:mm" → the UTC instant. Null for malformed
 * input or a time that does not exist (the hour skipped when clocks go
 * forward). An ambiguous autumn time resolves to the first (BST) occurrence.
 */
export function londonLocalToUtc(value: string): Date | null {
  const match = LOCAL_INPUT.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  if (Number.isNaN(asUtc)) return null;
  // The London offset is 0 or +1 hour: try both, keep the one that round-trips.
  for (const offsetHours of [1, 0]) {
    const candidate = new Date(asUtc - offsetHours * 3_600_000);
    if (toLondonLocalInput(candidate) === value.trim()) return candidate;
  }
  return null;
}

/** Hour of the day (0-23) in UK time. */
export function londonHour(date: Date): number {
  return londonParts(date).hour;
}

/** "Tue 1 Dec 2026, 10:30" in UK time. */
export function formatLondon(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONE,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
