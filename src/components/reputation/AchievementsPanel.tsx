import Link from "next/link";

import { Panel } from "@/components/portal/Detail";
import { BadgeList } from "@/components/reputation/BadgeList";
import type { Role } from "@/generated/prisma/enums";
import { achievementsFor } from "@/services/reputation/standing";

const BOARD: Record<string, string> = {
  AGENT: "Agents",
  SOLICITOR: "Solicitors",
  LEAD_INVESTOR: "Lead Investors",
};

/**
 * Achievements for every role (ADR-104; Brief §5): completed projects,
 * badges, leaderboard place and rating. Computed from system data only.
 */
export async function AchievementsPanel({
  profileId,
  role,
}: {
  profileId: string;
  role: Role;
}) {
  const data = await achievementsFor(profileId, role);
  return (
    <Panel
      title="Achievements"
      description="Worked out by PropLink from completed projects and published reviews."
      testId="achievements"
    >
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-muted">Completed projects</dt>
          <dd
            className="text-xl font-semibold text-primary"
            data-testid="achievements-completed"
          >
            {data.completed}
          </dd>
        </div>
        <div>
          <dt className="text-muted">Rating</dt>
          <dd className="text-xl font-semibold text-primary">
            {data.rating && data.rating.count > 0
              ? `${data.rating.average.toFixed(1)} ★ (${data.rating.count})`
              : "No reviews yet"}
          </dd>
        </div>
        {data.ranks.map((rank) => (
          <div key={rank.month}>
            <dt className="text-muted">
              {BOARD[rank.board]} board, {rank.month}
            </dt>
            <dd className="font-semibold text-primary">
              {rank.rank ? `#${rank.rank}` : "Not placed"}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-4">
        {data.badges.length > 0 ? (
          <BadgeList badges={data.badges} />
        ) : (
          <p className="text-sm text-muted">
            No badges yet. They come with completed work.
          </p>
        )}
        {data.featured && (
          <p className="mt-2 text-xs font-semibold text-accent">
            Featured: your profile is highlighted as a subscriber.
          </p>
        )}
      </div>
      <p className="mt-4 text-sm">
        <Link href="/leaderboards" className="font-semibold text-accent">
          See the monthly leaderboards →
        </Link>
      </p>
    </Panel>
  );
}
