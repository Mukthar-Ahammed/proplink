import type { BadgeView } from "@/services/reputation/standing";

/** Badges earned from system data (ADR-104); members cannot edit them. */
export function BadgeList({ badges }: { badges: BadgeView[] }) {
  if (badges.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" data-testid="badge-list">
      {badges.map((badge) => (
        <li
          key={`${badge.kind}:${badge.level}:${badge.board ?? ""}`}
          className="rounded-full border border-accent/30 bg-pale px-3 py-1 text-xs font-semibold text-primary"
        >
          {badge.label}
        </li>
      ))}
    </ul>
  );
}
