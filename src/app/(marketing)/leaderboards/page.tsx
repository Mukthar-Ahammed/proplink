import Link from "next/link";

import { monthlyLeaderboard } from "@/services/reputation/standing";
import type { BoardKind } from "@/services/reputation/standingRules";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leaderboards" };

const BOARDS: { kind: BoardKind; label: string }[] = [
  { kind: "AGENT", label: "Agents" },
  { kind: "SOLICITOR", label: "Solicitors" },
  { kind: "LEAD_INVESTOR", label: "Lead Investors" },
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function recentMonths(
  now: Date,
  count: number,
): { key: string; date: Date; label: string }[] {
  return Array.from({ length: count }, (_, offset) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    return { key, date, label: `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}` };
  });
}

/**
 * Monthly leaderboards (ADR-104; Brief §7, §10): projects whose sale was
 * confirmed in the month, then rating. Never an email or phone number;
 * Lead Investors appear by their anonymous platform ID, private profiles
 * not at all; members with an upheld complaint are left out.
 */
export default async function LeaderboardsPage({
  searchParams,
}: {
  searchParams: Promise<{ board?: string; month?: string }>;
}) {
  const params = await searchParams;
  const months = recentMonths(new Date(), 12);
  const board = BOARDS.find((b) => b.kind === params.board) ?? BOARDS[0]!;
  const month = months.find((m) => m.key === params.month) ?? months[0]!;
  const rows = await monthlyLeaderboard(board.kind, month.date, { take: 25 });

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <h1 className="text-3xl font-bold text-primary">Leaderboards</h1>
      <p className="mt-4 text-sm leading-6 text-body">
        Who completed the most projects on PropLink each month. Ties go to the higher
        rating. Everything here is worked out from completed sales and published reviews;
        nobody can edit it. Lead Investors are shown by an anonymous ID.
      </p>

      <nav className="mt-8 flex flex-wrap gap-2" aria-label="Board">
        {BOARDS.map((b) => (
          <Link
            key={b.kind}
            href={`/leaderboards?board=${b.kind}&month=${month.key}`}
            aria-current={b.kind === board.kind ? "page" : undefined}
            className={`rounded-full px-4 py-1.5 text-sm font-semibold ${
              b.kind === board.kind
                ? "bg-primary text-white"
                : "border border-line bg-white text-primary"
            }`}
          >
            {b.label}
          </Link>
        ))}
      </nav>
      <nav className="mt-3 flex flex-wrap gap-2 text-xs" aria-label="Month">
        {months.map((m) => (
          <Link
            key={m.key}
            href={`/leaderboards?board=${board.kind}&month=${m.key}`}
            aria-current={m.key === month.key ? "page" : undefined}
            className={m.key === month.key ? "font-semibold text-primary" : "text-accent"}
          >
            {m.label}
          </Link>
        ))}
      </nav>

      <section className="mt-8" aria-labelledby="board-title">
        <h2 id="board-title" className="text-xl font-semibold text-secondary">
          {board.label} · {month.label}
        </h2>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-muted">No completed projects this month yet.</p>
        ) : (
          <ol
            className="mt-4 divide-y divide-line rounded-2xl border border-line bg-white"
            data-testid="leaderboard"
          >
            {rows.map((row) => (
              <li
                key={row.profileId}
                className="flex items-center gap-4 px-4 py-3 text-sm"
              >
                <span className="w-8 text-lg font-bold text-primary">{row.rank}</span>
                <span className="flex-1 text-body">
                  {row.publicId && board.kind !== "LEAD_INVESTOR" ? (
                    <Link
                      href={`/u/${row.publicId}`}
                      className="font-semibold text-primary"
                    >
                      {row.label}
                    </Link>
                  ) : (
                    <span className="font-semibold text-primary">{row.label}</span>
                  )}
                </span>
                <span className="text-muted">
                  {row.completed} completed
                  {row.rating && row.rating.count > 0
                    ? ` · ${row.rating.average.toFixed(1)} ★ (${row.rating.count})`
                    : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
